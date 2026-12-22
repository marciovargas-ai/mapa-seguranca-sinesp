import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, OnDestroy, signal, untracked, viewChild } from '@angular/core';
import { analisarLocal, ocorrenciasPerto, RAIO_CEP_KM, RAIO_UNIDADE_KM } from '../core/proximidade';
import { formatarCep, formatarCoordenada, PontoCep } from '../core/cep';
import { explicarGrau, grauDe } from '../core/confianca';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { PinoDialogoComponent } from '../pino-dialogo';
import { PontoServicos, ServicosDialogoComponent } from '../servicos-dialogo';
import { BaseServicos, CAT_SERVICO, CATS_PRINCIPAIS, carregarServicos, CatServico, kmTexto, linkComoChegar, maisProximos, RAIO_MAX_SERVICO_KM, ServicoPerto } from '../core/servicos';
import { dataCurta } from '../core/favoritos';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { CacheDisco } from '../core/cache-disco';
import { CATEGORIA_POR_ID, CATEGORIAS, CFG, COR_NIVEL, ESTADOS, NOME_NIVEL, ROTULOS_PRECISAO } from '../core/dados';
import { BairroResumo } from '../core/bairros';
import { Ocorrencia, Zona } from '../core/modelos';
import { municipioPorCodigo } from '../core/municipios';
import { Camadas, PainelStore, Relato, UnidadeShopee } from '../core/painel.store';
import { NOME_CAT_OFICIAL } from '../core/oficial';
import { Servidor } from '../core/servidor';
import { AreaIsp, baixarDadosPublicos, IspMunicipio, Tiroteio } from '../core/areas';
import { COR_TIPO_BR, dataBr, NOME_TIPO_BR, nomeTrecho, resumirCrimesBr, TIPOS_VIOLENCIA_BR, Trecho } from '../core/rodovias';
import { cadaN, distanciaKm, esc, fetchComTimeout, fmt, gravarLocal, lerLocal, normalizar, umACada, urlSegura } from '../core/util';

declare const L: any;

/** Escala sequencial (claro → vermelho escuro) do mapa por taxa municipal. */
const ESCALA = ['#fde0c5', '#facba6', '#f59e74', '#e5604b', '#c42e3c', '#8a1538'];
/** Bairros: amarelo → vermelho escuro (quantidade de ocorrências). */
const COR_TIROTEIO = ['#f59e0b', '#ef4444', '#7f1d1d'];
const gravidade = (t: { mortos: number; feridos: number }) => (t.mortos ? 2 : t.feridos ? 1 : 0);

/** Ponto dentro do contorno GeoJSON do município (sem contorno carregado, aceita). */
function dentroDoContorno(lat: number, lng: number, geo: any): boolean {
  if (!geo?.features?.length) return true;
  for (const f of geo.features) {
    const g = f.geometry; if (!g) continue;
    const polys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : [];
    for (const p of polys) {
      let d = false;
      for (const anel of p) {
        for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
          const [xi, yi] = anel[i], [xj, yj] = anel[j];
          if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) d = !d;
        }
      }
      if (d) return true;
    }
  }
  return false;
}

const ESCALA_BAIRRO = ['#fde047', '#facc15', '#fb923c', '#f97316', '#ef4444', '#b91c1c', '#7f1d1d'];

@Component({
  selector: 'app-mapa',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.marcando]': 'modoMarcar()' },
  imports: [MatButtonModule, MatIconModule, MatMenuModule, MatCheckboxModule, MatTooltipModule],
  template: `
    <div class="mapa" #alvo role="application" aria-label="Mapa de ocorrências"></div>

    @if (store.pontoCepMapa(); as pc) {
      <div class="chip-cep" role="status">
        <button type="button" class="chip-cep-ir" (click)="abrirPopupCep(true)" matTooltip="Ver a análise do local">
          <mat-icon>location_on</mat-icon><span>@if (pc.nomePino) { <b translate="no">{{ pc.nomePino }}</b> · {{ pc.cidade }} }
            @else if (pc.tipo === 'end') { <b>Endereço</b> · {{ pc.logradouro || pc.bairro || pc.cidade }} }
            @else { <b>{{ pc.tipo === 'coord' ? 'Coordenada' : 'CEP' }} <span translate="no">{{ valorPonto(pc) }}</span></b> · {{ pc.logradouro || pc.bairro || pc.cidade }} }</span>
        </button>
        <button type="button" class="chip-cep-x" (click)="store.removerPontoCep()" matTooltip="Remover a marcação" aria-label="Remover a marcação"><mat-icon>close</mat-icon></button>
      </div>
    }
    <div class="controles">
      <button mat-mini-fab class="botao-mapa" [matMenuTriggerFor]="menuCamadas" matTooltip="Camadas do mapa" aria-label="Camadas do mapa">
        <mat-icon>layers</mat-icon>
      </button>
      <button mat-mini-fab class="botao-mapa" [class.ativo]="modoMarcar()" (click)="alternarModoMarcar()"
        [matTooltip]="modoMarcar() ? 'Cancelar a marcação' : 'Marcar um ponto no mapa'" [attr.aria-pressed]="modoMarcar()" aria-label="Marcar um ponto no mapa">
        <mat-icon>{{ modoMarcar() ? 'close' : 'add_location_alt' }}</mat-icon>
      </button>
    </div>
    @if (modoMarcar()) {
      <div class="dica-marcar" role="status"><mat-icon>touch_app</mat-icon> Toque ou clique no mapa para marcar o ponto</div>
    }
    <mat-menu #menuCamadas="matMenu" class="menu-camadas">
      @for (c of listaCamadas; track c.id) {
        <div mat-menu-item (click)="$event.stopPropagation(); store.alternarCamada(c.id)" role="menuitemcheckbox" [attr.aria-checked]="camadas()[c.id]">
          <mat-checkbox [checked]="camadas()[c.id]" (click)="$event.preventDefault()" tabindex="-1"></mat-checkbox>
          <mat-icon>{{ c.icone }}</mat-icon><span>{{ c.nome }}</span>
        </div>
      }
    </mat-menu>

    @if (legendaCoropletico(); as leg) {
      <div class="legenda" [class.sob-balao]="balaoAberto()" [class.recolhida]="legendaRecolhida()">
        <button type="button" class="legenda-cab" (click)="alternarLegenda()" [attr.aria-expanded]="!legendaRecolhida()"
          [attr.aria-label]="legendaRecolhida() ? 'Expandir legenda' : 'Recolher legenda'">
          <span class="legenda-titulo">{{ leg.titulo }}</span><mat-icon>{{ legendaRecolhida() ? 'expand_less' : 'expand_more' }}</mat-icon>
        </button>
        @if (!legendaRecolhida()) {
        <div class="legenda-sub">1 caso a cada N habitantes · 12 meses</div>
        <div class="escala">
          @for (f of leg.faixas; track $index) {
            <span><i [style.background]="f.cor"></i>{{ f.rotulo }}</span>
          }
          <span><i class="sem-dado"></i>sem registro</span>
        </div>
        }
      </div>
    } @else if (legenda(); as leg) {
      <div class="legenda" [class.sob-balao]="balaoAberto()" [class.recolhida]="legendaRecolhida()">
        <button type="button" class="legenda-cab" (click)="alternarLegenda()" [attr.aria-expanded]="!legendaRecolhida()"
          [attr.aria-label]="legendaRecolhida() ? 'Expandir legenda' : 'Recolher legenda'">
          <span class="legenda-titulo">{{ leg.total }} notícias em {{ leg.periodo >= 365 ? '12 meses' : leg.periodo >= 180 ? '6 meses' : leg.periodo + ' dias' }} · {{ leg.noMapa }} com local exato</span>
          <mat-icon>{{ legendaRecolhida() ? 'expand_less' : 'expand_more' }}</mat-icon>
        </button>
        @if (!legendaRecolhida()) {
        <div class="legenda-sub">{{ leg.bairro ? leg.bairro + ' contadas no bairro citado (área pintada)' : '' }}</div>
        @if (leg.oficial; as of) {
          <div class="legenda-oficial"><b>Dados oficiais · {{ of.orgao }}</b>
            <span>{{ of.total }} ocorrências registradas ({{ of.cats }}), {{ of.periodo }}. Bairros pintados pelo número oficial; aproxime o mapa para ver os quadrados com o local de cada crime contra a vida.</span></div>
        }
        @if (leg.delegacias) { <div class="legenda-fogo"><i class="area"></i>Áreas de delegacia: cor = mortes violentas (ISP-RJ, oficial)</div> }
        @if (leg.fogo; as fc) {
          <div class="legenda-fogo-bloco">
            <b>{{ fc.total }} tiroteios · Instituto Fogo Cruzado · 12 meses</b>
            <span><i style="background:#7f1d1d"></i>{{ fc.mortes }} com morte</span>
            <span><i style="background:#ef4444"></i>{{ fc.feridos }} com feridos</span>
            <span><i style="background:#f59e0b"></i>{{ fc.sem }} sem vítimas</span>
            @if (fc.disputa) { <span><i style="background:transparent;border:2px solid #a855f7"></i>{{ fc.disputa }} em disputa entre facções/milícia</span> }
          </div>
        }
        @if (leg.semLocal) {
          <details class="sem-bairro">
            <summary>{{ leg.semLocal }} sem bairro identificado</summary>
            <ul>
              @for (o of leg.listaSem; track o.id) {
                <li><a [href]="o.link" target="_blank" rel="noopener" translate="no">{{ o.titulo }}</a> <small>{{ o.data }}</small></li>
              }
            </ul>
          </details>
        }
        <div class="cats">
          @for (c of leg.cats; track c.id) {
            <button type="button" class="cat" [class.ativa]="store.categorias().includes(c.id)" (click)="store.alternarCategoria(c.id)"
              [attr.aria-pressed]="store.categorias().includes(c.id)" [title]="'Filtrar: ' + c.nome"><i [style.background]="c.cor"></i>{{ c.curto }} {{ c.qtd }}</button>
          }
        </div>
        @if (camadas().calor) { <div class="gradiente"><span>menor</span><div></div><span>maior</span></div> }
        @if (camadas().zonas && leg.zonas) { <div class="legenda-zona"><i></i> Zona vermelha (concentração)</div> }
        @if (camadas().brs) {
          @let rb = resumoBrs();
          <div class="legenda-brs">
            @if (rb.total) {
              <span><b>Crimes nas BRs:</b> {{ rb.total }} {{ rb.total === 1 ? 'notícia' : 'notícias' }} · {{ rb.trechos.length }} {{ rb.trechos.length === 1 ? 'trecho' : 'trechos' }}</span>
              <span class="cores">@for (c of coresBr; track c.t) { <span><i [style.background]="c.cor"></i>{{ c.nome }}</span> }</span>
            } @else if (store.crimesBr()) { <span>Crimes nas BRs: nenhuma notícia {{ store.escopo() === 'ESTADO' ? 'no estado' : 'neste município' }} no período</span> }
            @else { <span>Crimes nas BRs: carregando…</span> }
          </div>
        }
        @if (camadas().unidades) {
          <div class="legenda-unidades">
            @if (store.unidades(); as u) {
              @if (u.carregando) { <i class="pino-unidade" aria-hidden="true"><span></span></i> Carregando unidades Shopee… }
              @else if (u.erro) { <i class="pino-unidade" aria-hidden="true"><span></span></i> Unidades Shopee: {{ u.erro }} }
              @else {
                @let vis = unidadesVisiveis();
                @let aprox = aproximadasVisiveis();
                <i class="pino-unidade" aria-hidden="true"><span></span></i>
                @if (vis.length) { {{ vis.length }} {{ vis.length === 1 ? 'unidade Shopee' : 'unidades Shopee' }} {{ store.escopo() === 'ESTADO' ? 'no estado' : 'em ' + store.cidade() }} }
                @else { Nenhuma unidade Shopee {{ store.escopo() === 'ESTADO' ? 'neste estado' : 'em ' + store.cidade() }} }
                @if (camadas().servicos && exatasVisiveis().length) {
                  <button type="button" class="bt-servicos-todas" (click)="abrirServicosUnidades()">
                    <mat-icon>picture_as_pdf</mat-icon> Serviços públicos perto {{ exatasVisiveis().length === 1 ? 'da unidade' : 'das ' + exatasVisiveis().length + ' unidades' }}</button>
                }
                @if (aprox) { <small>({{ aprox }} {{ aprox === 1 ? 'aproximada' : 'aproximadas' }}, sem coordenada na planilha)</small> }
              }
            }
          </div>
        }
        }
      </div>
    }
  `,
  styles: `
    :host { position: relative; display: block; height: 100%; min-height: 0; }
    .mapa { position: absolute; inset: 0; background: var(--mat-sys-surface-container); }
    .chip-cep { position: absolute; top: 12px; left: 12px; z-index: 900; display: flex; align-items: center; max-width: calc(100% - 84px);
      background: #113366; color: #fff; border-radius: 999px; box-shadow: 0 4px 14px rgba(0, 0, 0, .3); font: var(--mat-sys-body-medium); }
    .chip-cep button { border: 0; background: none; color: inherit; cursor: pointer; display: flex; align-items: center; font: inherit; }
    .chip-cep-ir { gap: 6px; padding: 6px 4px 6px 10px; min-width: 0; }
    .chip-cep-ir span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .chip-cep-ir mat-icon { color: #EE4D2D; flex: none; }
    .chip-cep-x { padding: 6px 10px 6px 4px; opacity: .85; }
    .chip-cep-x:hover { opacity: 1; }
    .chip-cep mat-icon { font-size: 20px; width: 20px; height: 20px; }
    .controles { position: absolute; top: 12px; right: 12px; z-index: 900; display: flex; flex-direction: column; gap: 8px; }
    .botao-mapa { background: var(--mat-sys-surface-container-lowest); color: var(--mat-sys-on-surface); }
    .botao-mapa.ativo { background: #113366; color: #fff; }
    .dica-marcar { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 900; display: flex; align-items: center; gap: 6px;
      background: #113366; color: #fff; border-radius: 999px; padding: 6px 14px; font: var(--mat-sys-body-medium); box-shadow: 0 4px 14px rgba(0, 0, 0, .3); max-width: calc(100% - 140px); }
    .dica-marcar mat-icon { font-size: 18px; width: 18px; height: 18px; flex: none; }
    :host(.marcando) .mapa { cursor: crosshair; }
    .bt-servicos-todas { display: inline-flex; align-items: center; gap: 4px; border: 1px solid #EE4D2D; color: #EE4D2D; background: none; border-radius: 999px;
      padding: 2px 10px 2px 6px; font: inherit; font-size: 12px; cursor: pointer; }
    .bt-servicos-todas mat-icon { font-size: 16px; width: 16px; height: 16px; }
    .legenda-brs { display: grid; gap: 4px; margin-top: 6px; font-size: 12px; }
    .legenda-brs .cores { display: flex; flex-wrap: wrap; gap: 4px 10px; }
    .legenda-brs .cores span { display: inline-flex; align-items: center; gap: 4px; }
    .legenda-brs i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
    .legenda-unidades { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 6px; font-size: 12px; }
    .legenda-unidades small { opacity: .75; }
    .legenda-unidades .pino-unidade { position: relative; display: inline-block; width: 18px; height: 18px; flex: none; }
    .legenda-unidades .pino-unidade span { border-width: 1.5px; border-radius: 4px; }
    .legenda {
      position: absolute; left: 12px; bottom: 12px; z-index: 800; max-width: min(300px, calc(100% - 80px));
      background: color-mix(in srgb, var(--mat-sys-surface-container-lowest) 94%, transparent); backdrop-filter: blur(6px);
      border: 1px solid var(--borda-suave); border-radius: var(--raio-m); padding: 10px 12px; font: var(--mat-sys-body-small);
      box-shadow: var(--mat-sys-level1);
    }
    .legenda-titulo { font: var(--mat-sys-label-large); color: var(--mat-sys-on-surface); }
    /* Cabeçalho da legenda: toque recolhe ou expande (a escolha fica guardada; no celular começa recolhida) */
    .legenda-cab { all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: flex-start; gap: 4px; width: 100%; border-radius: 6px; }
    .legenda-cab:focus-visible { outline: 2px solid var(--mat-sys-primary); outline-offset: 2px; }
    .legenda-cab .legenda-titulo { flex: 1; min-width: 0; }
    .legenda-cab mat-icon { flex: none; font-size: 20px; width: 20px; height: 20px; color: var(--mat-sys-on-surface-variant); }
    .legenda:not(.recolhida) .legenda-cab { margin-bottom: 2px; }
    .legenda.recolhida { padding: 6px 8px 6px 12px; }
    .legenda.recolhida .legenda-titulo { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .legenda-sub { color: var(--mat-sys-on-surface-variant); margin-bottom: 6px; }
    .legenda-fogo { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
    .legenda-fogo i { width: 10px; height: 10px; border-radius: 50%; background: #dc2626; border: 2px solid #111827; }
    .legenda-fogo i.area { border-radius: 2px; background: linear-gradient(90deg, #fde0c5, #8a1538); border: 1px solid #7f1d1d; flex: none; }
    .legenda-fogo-bloco { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-bottom: 6px; }
    .legenda-fogo-bloco b { flex-basis: 100%; font-weight: 500; }
    .legenda-fogo-bloco span { display: inline-flex; align-items: center; gap: 5px; }
    .legenda-fogo-bloco i { width: 10px; height: 10px; border-radius: 50%; border: 1px solid #111827; }
    .sem-bairro { margin: -2px 0 6px; color: var(--mat-sys-on-surface-variant); }
    .sem-bairro summary { cursor: pointer; }
    .sem-bairro ul { max-height: 160px; overflow: auto; margin: 4px 0 0; padding-left: 16px; }
    .sem-bairro li { margin: 2px 0; }
    .sem-bairro a { color: var(--mat-sys-primary); }
    .cats, .escala { display: flex; flex-wrap: wrap; gap: 4px 10px; }
    .escala span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
    .cat { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; font: inherit; color: inherit; background: none; cursor: pointer;
      border: 1px solid transparent; border-radius: 999px; padding: 1px 6px; margin-left: -6px; }
    .cat:hover { border-color: var(--mat-sys-outline-variant); }
    .cat.ativa { border-color: var(--mat-sys-primary); background: var(--mat-sys-primary-container); }
    .cats i { width: 9px; height: 9px; border-radius: 50%; }
    .escala i { width: 14px; height: 10px; border-radius: 2px; }
    .escala i.sem-dado { background: transparent; border: 1px dashed var(--mat-sys-outline); }
    .gradiente { display: flex; align-items: center; gap: 6px; margin-top: 6px; color: var(--mat-sys-on-surface-variant); }
    .gradiente div { flex: 1; height: 6px; border-radius: 3px; background: linear-gradient(90deg, #3b82f6, #22c55e, #eab308, #f97316, #dc2626); }
    .legenda-zona { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .legenda-zona i { width: 12px; height: 12px; border-radius: 50%; border: 2px solid #dc2626; background: rgba(220, 38, 38, .2); }
    @media (max-width: 600px) { .legenda { font-size: 11px; padding: 6px 10px; max-width: 220px; } .cats, .legenda-zona { display: none; } .legenda.sob-balao { display: none; } }
  `,
})
export class MapaComponent implements OnDestroy {
  protected readonly store = inject(PainelStore);
  private readonly dialog = inject(MatDialog);
  private readonly alvo = viewChild.required<ElementRef<HTMLDivElement>>('alvo');
  protected readonly camadas = this.store.camadas;

  protected readonly listaCamadas: { id: keyof Camadas; nome: string; icone: string }[] = [
    { id: 'zonas', nome: 'Zonas vermelhas', icone: 'crisis_alert' },
    { id: 'calor', nome: 'Mapa de calor', icone: 'local_fire_department' },
    { id: 'pinos', nome: 'Ocorrências', icone: 'location_on' },
    { id: 'oficial', nome: 'Dados oficiais por bairro (secretaria)', icone: 'verified' },
    { id: 'delegacias', nome: 'Áreas de delegacia (oficial, RJ)', icone: 'local_police' },
    { id: 'bairros', nome: 'Nomes dos bairros', icone: 'label' },
    { id: 'fronteira', nome: 'Limite do município', icone: 'border_outer' },
    { id: 'vizinhos', nome: 'Municípios vizinhos (proporção oficial)', icone: 'grid_view' },
    { id: 'coropletico', nome: 'Proporção por município (aba Estado)', icone: 'map' },
    { id: 'unidades', nome: 'Unidades Shopee', icone: 'warehouse' },
    { id: 'servicos', nome: 'Serviços públicos perto das unidades e do pino (PM, Polícia Civil, Guarda, Bombeiros, saúde)', icone: 'emergency' },
    { id: 'relatos', nome: 'Relatos das equipes Shopee', icone: 'campaign' },
    { id: 'brs', nome: 'Crimes nas BRs (assalto, roubo de carga, homicídio)', icone: 'remove_road' },
    { id: 'prf', nome: 'Trechos com mais acidentes nas BRs (PRF)', icone: 'add_road' },
    { id: 'satelite', nome: 'Satélite', icone: 'satellite_alt' },
    { id: 'mapaEscuro', nome: 'Mapa escuro', icone: 'dark_mode' },
  ];

  private map: any = null;
  private renderer: any;
  private tiles: Record<string, any> = {};
  private layerFronteira: any;
  private layerZonas: any;
  private layerSemLocal: any;
  private layerFogo: any;
  private layerCep: any;
  private markerCep: any;
  private cepDesenhado = '';
  /** No celular, a legenda some enquanto um balão está aberto (ela ficava por cima do balão). */
  protected readonly balaoAberto = signal(false);
  /** Legenda recolhida (só o título). Guarda a escolha; sem escolha, começa recolhida no celular. */
  protected readonly legendaRecolhida = signal(((): boolean => {
    const v = lerLocal('legendaRecolhida');
    if (v === '1' || v === '0') return v === '1';
    try { return matchMedia('(max-width: 600px)').matches; } catch { return false; }
  })());
  protected alternarLegenda(): void {
    const v = !this.legendaRecolhida();
    this.legendaRecolhida.set(v);
    gravarLocal('legendaRecolhida', v ? '1' : '0');
  }
  private layerUnidades: any;
  private layerServicos: any;
  private layerLinhasServicos: any;
  /** Base de serviços públicos por UF (undefined = ainda não pedida; null = indisponível). */
  private readonly servicosPorUf = signal<Record<string, BaseServicos | null>>({});
  private readonly ufsPedidas = new Set<string>();
  /** Pontos de referência dos balões abertos (unidade ou pino), pelo id do botão. */
  private readonly pontosServ = new Map<string, PontoServicos>();
  /** Clique no mapa marca um ponto (botão do mapa); clique direito ou toque longo marcam sempre. */
  protected readonly modoMarcar = signal(false);
  private layerRelatos: any;
  private layerPrf: any;
  private layerBrs: any;
  /** Resumo das notícias de violência nas BRs do recorte (estado ou cidade) no período do painel. */
  protected readonly resumoBrs = computed(() => resumirCrimesBr(this.store.crimesBrRecorte()));
  protected readonly coresBr = TIPOS_VIOLENCIA_BR.map((t) => ({ t, nome: NOME_TIPO_BR[t], cor: COR_TIPO_BR[t] }));
  /** Trechos críticos das rodovias federais (robô prf_trechos.py): só baixa quando a camada é ligada. */
  private readonly prf = signal<{ periodo: string; fonte: string; trechos: (string | number)[][] } | null>(null);
  private prfPedido = false;
  private layerDelegacias: any;
  private layerOficial: any;
  /** Contorno do município aberto (IBGE): pontos fora dele não entram no mapa. */
  private readonly contorno = signal<any>(null);
  /** Unidades Shopee do local aberto: na cidade, as que ficam dentro do contorno do município
   *  (ou têm o nome da cidade na planilha); no estado, todas as unidades daquela UF. */
  protected readonly unidadesVisiveis = computed(() => {
    const lista = this.store.unidades()?.lista || [];
    const uf = this.store.uf();
    const doEstado = lista.filter((u) => u.uf === uf);
    if (this.store.escopo() === 'ESTADO') return doEstado;
    const cidade = normalizar(this.store.cidade());
    const geo = this.contorno();
    return doEstado.filter((u) => normalizar(u.cidade) === cidade
      || (u.origem === 'planilha' && !!geo?.features?.length && dentroDoContorno(u.lat, u.lng, geo)));
  });
  protected readonly exatasVisiveis = computed(() => this.unidadesVisiveis().filter((u) => u.origem === 'planilha'));
  protected readonly aproximadasVisiveis = computed(() => this.unidadesVisiveis().filter((u) => u.origem !== 'planilha').length);
  private layerBairros: any;
  private layerCoropletico: any;
  private cluster: any;
  private calor: any = null;
  private pontosCalor: [number, number, number][] = [];
  private usuarioMoveu = false;
  private movimentoProgramatico = false;
  private tokenFronteira = 0;
  private tokenCoropletico = 0;
  private ufEnquadradaCoropletico = '';
  private ultimoEnquadramento = '';
  private observador?: ResizeObserver;
  private readonly malhaEstado = signal<{ uf: string; geo: any } | null>(null);

  /** O mapa por taxa aparece na aba Estado quando há panorama do Sinesp. */
  private readonly coropleticoAtivo = computed(() => {
    const p = this.store.panorama();
    return this.store.aba() === 'ESTADO' && this.camadas().coropletico && !!p?.disponivel && p.uf === this.store.uf() && !!p.rankings?.length;
  });
  /** Na cidade, os municípios em volta aparecem coloridos pela taxa oficial, bem claros, para dar contexto. */
  private readonly vizinhosAtivo = computed(() => {
    const p = this.store.panorama();
    return !this.coropleticoAtivo() && this.store.escopo() === 'CIDADE' && this.camadas().vizinhos && !!p?.disponivel && p.uf === this.store.uf() && !!p.rankings?.length;
  });

  protected readonly legendaCoropletico = computed(() => {
    if (!this.coropleticoAtivo() || !this.malhaEstado()) return null;
    const r = this.store.panorama()!.rankings![this.store.eventoPanorama()] || this.store.panorama()!.rankings![0];
    const limites = this.limites(Object.values(r.valoresTaxa));
    if (!limites.length) return null;
    const faixas = ESCALA.slice(0, limites.length + 1).map((cor, i) => ({
      cor, rotulo: i === 0 ? 'mais de ' + cadaN(limites[0]) : i === limites.length ? 'menos de ' + cadaN(limites[i - 1]) : cadaN(limites[i]) + '–' + cadaN(limites[i - 1]),
    }));
    return { titulo: r.evento, faixas };
  });

  /**
   * Pontos com local exato. Na cidade com contornos de bairro, a notícia geocodificada só até o
   * bairro (centro do bairro) não vira ponto: entra na cor do bairro, para não empilhar no centro.
   */
  private exatas(f: { precisas: Ocorrencia[] }, b: { lista: BairroResumo[] }): Ocorrencia[] {
    const comContorno = this.store.escopo() === 'CIDADE' && b.lista.some((x) => x.aneis?.length);
    const geo = this.store.escopo() === 'CIDADE' ? this.contorno() : null;
    return f.precisas.filter((o) => (!comContorno || o.precisao !== 'BAIRRO') && dentroDoContorno(o.lat!, o.lng!, geo));
  }

  protected readonly legenda = computed(() => {
    const f = this.store.filtrados();
    if (!f.todas.length && !this.store.oficialBairros()) return null;
    const peloBairro = this.store.escopo() === 'CIDADE' ? this.store.bairrosMapa().peloBairro : [];
    const noBairro = new Set(peloBairro.map((a) => a.o));
    const sem = f.semLocal.filter((o) => !noBairro.has(o));
    return {
      total: fmt(f.todas.length), noMapa: fmt(this.exatas(f, this.store.bairrosMapa()).length), bairro: peloBairro.length ? fmt(peloBairro.length) : '',
      semLocal: sem.length ? fmt(sem.length) : '', listaSem: sem.slice(0, 30),
      oficial: (() => {
        const ob = this.camadas().oficial ? this.store.oficialBairros() : null;
        return ob ? { orgao: ob.dado.orgao, total: fmt(ob.cats.reduce((a, c) => a + (ob.dado.cats[c] || 0), 0)), periodo: ob.dado.periodo, cats: ob.cats.length >= 8 ? 'todos os tipos' : ob.cats.map((c) => NOME_CAT_OFICIAL[c].toLowerCase()).join(', ') } : null;
      })(),
      delegacias: this.camadas().delegacias && !!this.store.ispCidade()?.areas.some((a) => a.aneis?.length),
      fogo: (() => {
        const it = (this.store.fogoCidade()?.dado?.itens || []).filter((t) => dentroDoContorno(t.lat, t.lng, this.contorno()));
        return it.length ? { total: fmt(it.length), mortes: fmt(it.filter((t) => gravidade(t) === 2).length), feridos: fmt(it.filter((t) => gravidade(t) === 1).length),
          sem: fmt(it.filter((t) => gravidade(t) === 0).length), disputa: it.some((t) => t.gp) ? fmt(it.filter((t) => t.gp).length) : '' } : null;
      })(),
      periodo: this.store.periodoDias(),
      cats: CATEGORIAS.filter((c) => f.porCat[c.id]).map((c) => ({ ...c, qtd: fmt(f.porCat[c.id]) })), zonas: f.zonas.length,
    };
  });

  constructor() {
    effect(() => { if (this.map) return; this.iniciar(this.alvo().nativeElement); });
    effect(() => { const c = this.camadas(); c.satelite; c.mapaEscuro; untracked(() => this.aplicarBase()); });
    effect(() => {
      const f = this.store.filtrados(); const c = this.camadas(); const cor = this.coropleticoAtivo(); const b = this.store.bairrosMapa();
      this.contorno(); this.store.oficialBairros(); this.store.periodoDias();
      untracked(() => this.renderizar(f, c, cor, b));
    });
    effect(() => {
      const d = this.store.dados(); const ver = this.camadas().fronteira; const esc = this.store.escopo();
      untracked(() => this.desenharFronteira(d?.codigoIbge || '', ver, esc === 'ESTADO'));
    });
    effect(() => {
      const d = this.store.dados();
      if (!d || d.vazio) return;
      untracked(() => this.enquadrar());
    });
    effect(() => {
      const ativo = this.coropleticoAtivo(); const viz = this.vizinhosAtivo(); const uf = this.store.uf(); const ev = this.store.eventoPanorama(); const malha = this.malhaEstado();
      this.store.populacao(); this.store.cidade();
      untracked(() => this.desenharCoropletico(ativo, uf, ev, malha, viz));
    });
    effect(() => {
      const f = this.store.foco();
      if (!f || !this.map) return;
      this.usuarioMoveu = true;
      if (f.raio) this.map.flyToBounds(L.latLng(f.lat, f.lng).toBounds(f.raio * 2.4), { duration: 0.5, maxZoom: 16 });
      else this.map.flyTo([f.lat, f.lng], f.zoom || 16, { duration: 0.5 });
      if (window.innerWidth <= 900) this.alvo().nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    // Mudou o local: volta a enquadrar automaticamente
    effect(() => {
      const i = this.store.ispCidade(); const c = this.camadas(); const cor = this.coropleticoAtivo();
      untracked(() => this.desenharDelegacias(i, c.delegacias && !cor && this.store.escopo() === 'CIDADE'));
    });
    effect(() => {
      const f = this.store.fogoCidade(); const c = this.camadas(); const cor = this.coropleticoAtivo(); const geo = this.contorno();
      untracked(() => this.desenharFogo((f?.dado?.itens || []).filter((t) => dentroDoContorno(t.lat, t.lng, geo)), c.pinos && !cor));
    });
    effect(() => {
      const ver = this.camadas().unidades; const lista = this.unidadesVisiveis();
      untracked(() => this.desenharUnidades(ver ? lista : []));
    });
    // Serviços públicos: baixa a base do estado quando há unidade ou pino no mapa; desenha os mais próximos de cada um
    effect(() => {
      const c = this.camadas(); const pc = this.store.pontoCepMapa(); const uf = this.store.uf();
      untracked(() => {
        if (!c.servicos) return;
        if (c.unidades && uf) this.pedirServicos(uf);
        if (pc) this.pedirServicos(pc.uf);
      });
    });
    effect(() => {
      const c = this.camadas(); const pc = this.store.pontoCepMapa(); const bases = this.servicosPorUf();
      const unid = c.unidades ? this.exatasVisiveis() : [];
      untracked(() => this.desenharServicos(c.servicos ? unid : [], c.servicos ? pc : null, bases));
    });
    effect(() => {
      const ver = this.camadas().relatos; this.store.uf(); this.store.cidade(); this.store.escopo();
      untracked(() => { if (ver) this.store.carregarRelatos(); });
    });
    effect(() => {
      const ver = this.camadas().relatos; const r = this.store.relatos();
      untracked(() => this.desenharRelatos(ver ? r?.lista || [] : [], r?.tipos || {}));
    });
    effect(() => {
      const ver = this.camadas().prf; const dado = this.prf(); const uf = this.store.uf();
      untracked(() => {
        if (ver && !dado && !this.prfPedido) { this.prfPedido = true; baixarDadosPublicos('prf_trechos.json', 'PRF_TRECHOS1', 7).then((d) => this.prf.set(d), () => (this.prfPedido = false)); }
        this.desenharPrf(ver && dado ? dado.trechos.filter((t) => t[0] === uf) : [], dado);
      });
    });
    effect(() => {
      const ver = this.camadas().brs; const r = this.resumoBrs();
      untracked(() => {
        if (ver) this.store.carregarCrimesBr();
        this.desenharBrs(ver ? r.trechos : []);
      });
    });
    effect(() => {
      const p = this.store.pontoCepMapa();
      untracked(() => this.desenharCep(p));
    });
    effect(() => { this.store.uf(); this.store.cidade(); this.usuarioMoveu = false; this.ultimoEnquadramento = ''; untracked(() => this.voarParaLocal()); });
  }

  ngOnDestroy(): void {
    this.observador?.disconnect();
    this.map?.remove();
  }

  private iniciar(el: HTMLElement): void {
    if (typeof L === 'undefined') return;
    const map = (this.map = L.map(el, { zoomControl: true, preferCanvas: true, minZoom: 4, maxZoom: 19 }).setView([-14.5, -51.5], 4));
    map.zoomControl.setPosition('bottomright');
    this.renderer = L.canvas({ padding: 0.4 });
    const pC = map.createPane('paneCoropletico'); pC.style.zIndex = 340;
    const pF = map.createPane('paneFronteira'); pF.style.zIndex = 350; pF.style.pointerEvents = 'none';
    const pB = map.createPane('paneBairros'); pB.style.zIndex = 360;
    const pZ = map.createPane('paneZonas'); pZ.style.zIndex = 450;
    // Número da zona acima dos pontos de notícia (senão o agrupamento de pontos no mesmo lugar cobre o número e o clique não abre o balão)
    const pZR = map.createPane('paneZonasRotulo'); pZR.style.zIndex = 630;
    const pR = map.createPane('paneRotulos'); pR.style.zIndex = 640;
    // Acima dos nomes de bairro, para o marcador de notícias sem endereço continuar clicável no centro da cidade
    const pSL = map.createPane('paneSemLocal'); pSL.style.zIndex = 645;
    // Pino do CEP pesquisado: acima de tudo que é do mapa; o raio de 1 km é só desenho (não recebe clique)
    const pCep = map.createPane('paneCep'); pCep.style.zIndex = 660;
    const pCepR = map.createPane('paneCepRaio'); pCepR.style.zIndex = 356; pCepR.style.pointerEvents = 'none';

    // Mapas base da Esri: não exigem chave de API
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const atrib = '&copy; Esri, HERE, Garmin, &copy; OpenStreetMap';
    // Ruas do OpenStreetMap (visual do painel antigo); se os blocos falharem, troca pelo mapa de ruas da Esri
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; colaboradores do OpenStreetMap', maxZoom: 19 });
    let falhas = 0;
    osm.on('tileerror', () => {
      if (++falhas !== 4) return;
      this.tiles['claro'] = L.tileLayer(esri + 'World_Street_Map/MapServer/tile/{z}/{y}/{x}', { attribution: atrib, maxZoom: 19 });
      this.map.removeLayer(osm);
      this.aplicarBase();
    });
    this.tiles['claro'] = osm;
    this.tiles['escuro'] = L.layerGroup([
      L.tileLayer(esri + 'Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { attribution: atrib, maxNativeZoom: 16, maxZoom: 19 }),
      L.tileLayer(esri + 'Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 16, maxZoom: 19 }),
    ]);
    this.tiles['satelite'] = L.tileLayer(esri + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: '&copy; Esri', maxZoom: 19 });

    this.layerCoropletico = L.layerGroup().addTo(map);
    this.layerFronteira = L.layerGroup().addTo(map);
    this.layerZonas = L.layerGroup().addTo(map);
    this.layerSemLocal = L.layerGroup().addTo(map);
    this.layerFogo = L.layerGroup().addTo(map);
    this.layerCep = L.layerGroup().addTo(map);
    map.on('popupopen', () => this.balaoAberto.set(true));
    map.on('popupclose', () => this.balaoAberto.set(false));
    const pU = map.createPane('paneUnidades'); pU.style.zIndex = 620;
    // Raio de 3 km das unidades: só desenho. Num painel próprio que não recebe clique; no painel das unidades,
    // a tela (canvas) do círculo cobria o mapa inteiro e bloqueava o clique em tudo que estava embaixo.
    const pRU = map.createPane('paneRaioUnidades'); pRU.style.zIndex = 355; pRU.style.pointerEvents = 'none';
    this.layerUnidades = L.layerGroup().addTo(map);
    const pS = map.createPane('paneServicos'); pS.style.zIndex = 615;
    const pLS = map.createPane('paneLinhasServicos'); pLS.style.zIndex = 456; pLS.style.pointerEvents = 'none';
    this.layerServicos = L.layerGroup().addTo(map);
    this.layerLinhasServicos = L.layerGroup().addTo(map);
    // Marcar um ponto: com o botão do mapa ligado, um clique; sempre, clique direito (computador) ou toque longo (celular)
    // Captura antes das camadas: no modo de marcar, o clique num bairro ou zona não abre o balão dela
    el.addEventListener('click', (ev) => {
      if (!this.modoMarcar()) return;
      if ((ev.target as HTMLElement)?.closest?.('.leaflet-control, .leaflet-popup')) return;
      ev.stopPropagation(); ev.preventDefault();
      const ll = map.mouseEventToLatLng(ev);
      this.modoMarcar.set(false);
      this.marcarPonto(ll.lat, ll.lng);
    }, true);
    map.on('contextmenu', (e: any) => { this.modoMarcar.set(false); this.marcarPonto(e.latlng.lat, e.latlng.lng); });
    // Botões dentro dos balões: um ouvinte só no mapa (o balão é refeito quando chega a base de serviços)
    el.addEventListener('click', (ev) => {
      const alvo = (ev.target as HTMLElement)?.closest?.('button') as HTMLElement | null;
      if (!alvo) return;
      if (alvo.classList.contains('bt-servicos')) { const pt = this.pontosServ.get(alvo.getAttribute('data-serv') || ''); if (pt) this.abrirServicos([pt]); }
      else if (alvo.classList.contains('bt-remover-cep')) this.store.removerPontoCep();
      else if (alvo.classList.contains('bt-salvar-pino')) { const pc = this.store.pontoCep(); if (pc) this.abrirSalvarPino(pc); }
    });
    map.on('popupopen', (e: any) => { const id = e.popup?._source?.options?.servId; if (id) this.desenharLinhasServicos(id); });
    map.on('popupclose', () => this.layerLinhasServicos?.clearLayers());
    this.layerDelegacias = L.layerGroup().addTo(map);
    this.layerOficial = L.layerGroup().addTo(map);
    this.layerBairros = L.layerGroup().addTo(map);
    this.cluster = typeof L.markerClusterGroup === 'function'
      ? L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 40, disableClusteringAtZoom: 16, showCoverageOnHover: false, spiderfyOnMaxZoom: true })
      : L.layerGroup();
    this.cluster.addTo(map);

    // Mapa limpo de longe: pontos oficiais e rótulos extras só aparecem ao aproximar
    const marcarZoom = () => {
      const z = map.getZoom(), cl = map.getContainer().classList;
      cl.toggle('zoom-longe', z < 13); cl.toggle('zoom-perto', z >= 14); cl.toggle('zoom-estado', z < 9);
    };
    map.on('zoomend', () => { this.atualizarCalor(); marcarZoom(); });
    marcarZoom();
    map.on('dragstart', () => (this.usuarioMoveu = true));
    map.on('zoomstart', () => { if (!this.movimentoProgramatico) this.usuarioMoveu = true; });
    map.on('moveend', () => (this.movimentoProgramatico = false));
    map.on('popupopen', (e: any) => {
      const botao = e.popup.getElement()?.querySelector('[data-abrir]');
      botao?.addEventListener('click', () => {
        const [uf, nome] = String(botao.getAttribute('data-abrir')).split('|');
        map.closePopup();
        this.store.abrirLocal(uf, nome);
      });
    });

    let timer: any;
    this.observador = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => { map.invalidateSize(); this.atualizarCalor(); }, 120); });
    this.observador.observe(el);
    this.aplicarBase();
  }

  private aplicarBase(): void {
    if (!this.map) return;
    const alvo = this.camadas().satelite ? this.tiles['satelite'] : this.camadas().mapaEscuro ? this.tiles['escuro'] : this.tiles['claro'];
    Object.values(this.tiles).forEach((t) => { if (t !== alvo && this.map.hasLayer(t)) this.map.removeLayer(t); });
    if (!this.map.hasLayer(alvo)) alvo.addTo(this.map);
  }

  private mover(fn: () => void): void { this.movimentoProgramatico = true; fn(); }

  private voarParaLocal(): void {
    const d = this.store.dados();
    if (!this.map || !d) return;
    const ehEstado = this.store.escopo() === 'ESTADO';
    this.mover(() => this.map.flyTo([d.centroLat, d.centroLng], ehEstado ? 6 : CFG.ZOOM_CIDADE, { duration: 0.6 }));
  }

  private enquadrar(): void {
    const d = this.store.dados();
    if (!this.map || this.usuarioMoveu || this.store.escopo() !== 'CIDADE' || !d) return;
    const chave = d.uf + '|' + d.cidade;
    if (this.ultimoEnquadramento === chave) return;
    const f = this.store.filtrados();
    if (f.precisas.length >= 3) {
      this.ultimoEnquadramento = chave;
      const b = L.latLngBounds(f.precisas.map((o) => [o.lat, o.lng]));
      this.mover(() => this.map.flyToBounds(b.pad(0.08), { padding: [30, 30], maxZoom: 15, duration: 0.6 }));
    }
  }

  private popup(o: Ocorrencia): string {
    const cat = CATEGORIA_POR_ID[o.cat], prec = ROTULOS_PRECISAO[o.precisao] || ROTULOS_PRECISAO['PENDENTE'];
    return `<div class="popup"><span class="popup-cat" style="color:${cat.cor}">${esc(cat.nome)}</span> · ${esc(o.data)}` +
      ` · <span class="popup-grau" title="${esc(explicarGrau(grauDe(o)))}">${esc(grauDe(o))}</span>` +
      `<div class="popup-titulo" translate="no">${esc(o.titulo)}</div><div class="popup-meta">${esc(o.bairro)} · ${esc(prec.nome)}</div>` +
      `<a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener"><b>Abrir notícia</b> (${esc(o.veiculo || 'fonte')})</a>` +
      (o.fontes ? `<div class="popup-meta">Também em: ${o.fontes.filter((f) => f.link !== o.link).slice(0, 4).map((f) => `<a href="${esc(urlSegura(f.link))}" target="_blank" rel="noopener">${esc(f.veiculo)}</a>`).join(', ')}</div>` : '') + '</div>';
  }

  /** Resumo do bairro: quantidade por tipo, gravidade e as notícias mais recentes. */
  /**
   * Áreas de delegacia (CISP) do ISP-RJ pintadas pela letalidade violenta dos últimos 12 meses
   * publicados: dado oficial, por baixo dos bairros.
   */
  private desenharDelegacias(isp: IspMunicipio | null, visivel: boolean): void {
    if (!this.map) return;
    this.layerDelegacias.clearLayers();
    const areas = (isp?.areas || []).filter((a) => a.aneis?.length);
    if (!visivel || !areas.length) return;
    const val = (a: AreaIsp) => a.u12['letalidade_violenta'] || 0;
    const max = Math.max(1, ...areas.map(val));
    for (const a of areas) {
      const v = val(a), antes = a.a12['letalidade_violenta'] || 0;
      const cor = ESCALA[Math.min(ESCALA.length - 1, Math.floor((Math.sqrt(v) / Math.sqrt(max)) * ESCALA.length))];
      const forma = L.polygon(a.aneis, { pane: 'paneCoropletico', renderer: this.renderer, color: '#7f1d1d', weight: 1, opacity: 0.7,
        fillColor: cor, fillOpacity: 0.5 });
      const linhas = Object.entries(isp!.campos).filter(([k]) => a.u12[k] != null)
        .map(([k, n]) => `<li>${esc(n)}: <b>${fmt(a.u12[k])}</b> <small>(antes ${fmt(a.a12[k] || 0)})</small></li>`).join('');
      forma.bindTooltip(`<b>${a.cisp}ª DP</b> · ${fmt(v)} mortes violentas (ISP, 12 meses)`, { sticky: true });
      forma.bindPopup(`<div class="popup"><b>Área da ${a.cisp}ª DP</b><br>Letalidade violenta: <b>${fmt(v)}</b> nos 12 meses (antes: ${fmt(antes)})` +
        `<ul class="lista-sem-local">${linhas}</ul><div class="popup-meta">Fonte oficial: ${esc(isp!.fonte)} · ${esc(isp!.periodo.de)} a ${esc(isp!.periodo.ate)}</div></div>`);
      this.layerDelegacias.addLayer(forma);
      if (a.lat != null && v > 0) {
        this.layerDelegacias.addLayer(L.marker([a.lat, a.lng], { pane: 'paneRotulos', keyboard: false, interactive: false,
          icon: L.divIcon({ className: 'rotulo-delegacia', iconSize: null, html: `<div>${a.cisp}ª DP · ${fmt(v)}</div>` }) }));
      }
    }
  }

  /** Tiroteios do Instituto Fogo Cruzado: local exato, checado pelo instituto (ponto vermelho com borda preta). */
  private desenharFogo(itens: Tiroteio[], visivel: boolean): void {
    if (!this.map) return;
    this.layerFogo.clearLayers();
    if (!visivel) return;
    // Mais graves por cima: sem vítima (laranja), com feridos (vermelho), com morte (vinho, maior)
    const ordem = itens.slice().sort((a, b) => gravidade(a) - gravidade(b));
    for (const t of ordem) {
      const g = gravidade(t);
      const m = L.circleMarker([t.lat, t.lng], { renderer: this.renderer, radius: [4, 5.5, 7.5][g], fillColor: COR_TIROTEIO[g],
        color: t.gp ? '#a855f7' : '#111827', weight: t.gp ? 2.2 : g === 2 ? 1.6 : 1, fillOpacity: 0.9 });
      m.bindPopup(() => `<div class="popup"><span class="popup-cat" style="color:#dc2626">Tiroteio</span> · ${esc(t.d)}` +
        `<div class="popup-titulo">${esc(t.bairro || 'Bairro não informado')}</div><div class="popup-meta">${esc(t.endereco)}</div>` +
        `${fmt(t.mortos)} mortos · ${fmt(t.feridos)} feridos${t.tipoAcao === 'presenca' ? ' · com presença de agentes' : t.policia ? ' · com ação policial' : ''}` +
        `${t.motivo ? '<br>Motivo: ' + esc(t.motivo) : ''}${t.gp ? '<br><b style="color:#a855f7">Disputa entre grupos armados (facção/milícia)</b>' : ''}` +
        `${t.mc?.length ? '<br>' + esc(t.mc.join(', ')) : ''}${t.rc?.length ? '<br>Recortes: ' + esc(t.rc.join(', ')) : ''}` +
        `${t.ch ? '<br><b>Chacina</b>' : ''}${t.ag && (t.ag.m || t.ag.f) ? `<br>Agentes: ${t.ag.m} mortos, ${t.ag.f} feridos` : ''}` +
        `${t.cr ? `<br>${t.cr} criança(s)/adolescente(s) atingido(s)` : ''}${t.bp ? '<br>Bala perdida' : ''}` +
        `${t.tr?.length ? '<br>Transporte interrompido: ' + esc(t.tr.join(', ')) : ''}${t.un ? '<br>Unidade: ' + esc(t.un) : ''}` +
        `<div class="popup-meta">Fonte: Instituto Fogo Cruzado (verificado, local exato)</div></div>`);
      this.layerFogo.addLayer(m);
    }
  }

  /** Unidades Shopee: quadrado laranja com S (azul = ainda não iniciada); ponto aproximado sai transparente e tracejado.
   *  Unidades no mesmo endereço viram um pino só, com o número de unidades e todas no balão. */
  private desenharUnidades(lista: UnidadeShopee[]): void {
    if (!this.map || !this.layerUnidades) return;
    this.layerUnidades.clearLayers();
    const grupos = new Map<string, UnidadeShopee[]>();
    for (const u of lista) {
      const k = u.lat.toFixed(5) + ',' + u.lng.toFixed(5);
      const g = grupos.get(k); if (g) g.push(u); else grupos.set(k, [u]);
    }
    for (const g of grupos.values()) {
      const u0 = g[0];
      const exato = g.some((u) => u.origem === 'planilha');
      const futura = g.every((u) => /not started/i.test(u.status));
      const icone = L.divIcon({ className: 'pino-unidade' + (exato ? '' : ' aproximado') + (futura ? ' futura' : ''),
        html: '<span></span>' + (g.length > 1 ? `<b>${g.length}</b>` : ''), iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -14] });
      const ex = g.find((u) => u.origem === 'planilha');
      const m = L.marker([u0.lat, u0.lng], { icon: icone, pane: 'paneUnidades', keyboard: false,
        title: g.map((u) => u.codigo + ' · ' + u.nome).join('\n'), servId: ex ? 'u:' + ex.codigo : '' });
      m.bindPopup(() => `<div class="popup popup-unidades">` + g.map((u) => this.popupUnidade(u)).join('<hr>') +
        (ex ? this.secaoServicos('u:' + ex.codigo, this.pontoDaUnidade(ex)) : '') + `</div>`, { maxHeight: 380, maxWidth: 340 });
      // Raio de 3 km em volta das unidades com endereço exato
      if (exato) this.layerUnidades.addLayer(L.circle([u0.lat, u0.lng], { radius: RAIO_UNIDADE_KM * 1000, pane: 'paneRaioUnidades', interactive: false,
        color: '#EE4D2D', weight: 1.2, dashArray: '4 6', fillColor: '#EE4D2D', fillOpacity: 0.04 }));
      m.on('click', () => this.map.flyTo([u0.lat, u0.lng], Math.max(this.map.getZoom(), exato ? 14 : u0.origem === 'cidade' ? 11 : 6), { duration: 0.5 }));
      this.layerUnidades.addLayer(m);
    }
  }

  /** Relatos internos com ponto (unidade escolhida no relato): triângulo laranja com "!". */
  private desenharRelatos(lista: Relato[], tipos: Record<string, string>): void {
    if (!this.map) return;
    if (!this.layerRelatos) this.layerRelatos = L.layerGroup().addTo(this.map);
    this.layerRelatos.clearLayers();
    for (const r of lista) {
      if (r.lat == null || r.lng == null) continue;
      const icone = L.divIcon({ className: 'pino-relato', html: '<span>!</span>', iconSize: [24, 24], iconAnchor: [12, 20], popupAnchor: [0, -18] });
      const m = L.marker([r.lat, r.lng], { icon: icone, pane: 'paneUnidades', keyboard: false, title: tipos[r.tipo] || r.tipo });
      m.bindPopup(`<div class="popup"><span class="popup-cat" style="color:#EE4D2D">Relato da equipe Shopee</span> · ${esc(r.data.split('-').reverse().join('/'))}${r.hora ? ' ' + esc(r.hora) : ''}` +
        ` · <span class="popup-grau" title="${esc(explicarGrau('B2'))}">B2</span>` +
        `<div class="popup-titulo">${esc(tipos[r.tipo] || r.tipo)}</div><div translate="no">${esc(r.descricao)}</div>` +
        `<div class="popup-meta">${esc([r.unidade && 'Unidade ' + r.unidade, r.bairro && 'Bairro ' + r.bairro].filter(Boolean).join(' · '))}</div>` +
        `<div class="popup-meta">${r.meu ? 'Registrado por você' : 'Registrado por equipe Shopee'} · visível só para contas @shopee.com</div></div>`, { maxWidth: 320 });
      this.layerRelatos.addLayer(m);
    }
  }

  /** Trechos de 5 km com mais acidentes (PRF): círculo maior = mais acidentes; vermelho = com mortes. */
  private desenharPrf(lista: (string | number)[][], dado: { periodo: string; fonte: string } | null): void {
    if (!this.map) return;
    if (!this.layerPrf) this.layerPrf = L.layerGroup().addTo(this.map);
    this.layerPrf.clearLayers();
    // Rótulo "BR-116 · km 245" no próprio mapa; de longe (estado inteiro) só nos 10 trechos com mais acidentes
    const top = new Set([...lista].sort((a, b) => +b[5] - +a[5]).slice(0, 10));
    for (const linha of lista) {
      const [uf, br, km, lat, lng, n, mortos, graves] = linha as [string, number, number, number, number, number, number, number];
      const cor = mortos >= 3 ? '#7f1d1d' : mortos ? '#dc2626' : '#f59e0b';
      const c = L.circleMarker([lat, lng], { radius: Math.min(16, 5 + Math.sqrt(n)), color: '#fff', weight: 1.5, fillColor: cor, fillOpacity: 0.85, renderer: this.renderer });
      c.bindPopup(`<div class="popup"><span class="popup-cat" style="color:${cor}">Rodovia federal · PRF</span>` +
        `<div class="popup-titulo">BR-${esc(String(br))}, km ${km} a ${km + 5} (${esc(uf)})</div>` +
        `<div>${fmt(n)} ${n === 1 ? 'acidente' : 'acidentes'}, ${fmt(mortos)} ${mortos === 1 ? 'morte' : 'mortes'} e ${fmt(graves)} ${graves === 1 ? 'ferido grave' : 'feridos graves'} em 12 meses</div>` +
        `<div class="popup-meta">${esc(dado?.fonte || 'PRF')} · ${esc(dado?.periodo || '')}. Acidentes de trânsito, não crimes.</div></div>`, { maxWidth: 300 });
      c.bindTooltip(`BR-${esc(String(br))} · km ${km}–${km + 5}`, { permanent: true, direction: 'right', offset: [8, 0], className: 'rotulo-prf' + (top.has(linha) ? '' : ' rotulo-prf-extra') });
      this.layerPrf.addLayer(c);
    }
  }

  /** Crimes nas BRs: um círculo por trecho de 10 km (ou por município, quando a notícia não diz o km).
   *  Tamanho = nº de notícias; cor = o tipo mais grave do trecho. */
  private desenharBrs(trechos: Trecho[]): void {
    if (!this.map) return;
    if (!this.layerBrs) this.layerBrs = L.layerGroup().addTo(this.map);
    this.layerBrs.clearLayers();
    const top = new Set(trechos.slice(0, 10));
    for (const t of trechos) {
      const tipoCor = TIPOS_VIOLENCIA_BR.find((x) => t.tipos[x]) || 'ROUBO';
      const cor = COR_TIPO_BR[tipoCor];
      const lado = 7 + Math.min(10, Math.sqrt(t.total) * 2.2);
      const icone = L.divIcon({ className: 'marcador-br', iconSize: [lado * 2, lado * 2],
        html: `<span style="background:${cor};width:${lado * 2}px;height:${lado * 2}px"><b>${t.total > 1 ? t.total : ''}</b></span>` });
      const m = L.marker([t.lat, t.lng], { icon: icone, keyboard: true, title: nomeTrecho(t) });
      const tipos = TIPOS_VIOLENCIA_BR.filter((x) => t.tipos[x]).map((x) => `${esc(NOME_TIPO_BR[x])}: ${t.tipos[x]}`).join(' · ');
      const lista = t.ultimas.map((o) => {
        const url = urlSegura(o.link);
        const titulo = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(o.titulo)}</a>` : esc(o.titulo);
        return `<li><span style="color:${COR_TIPO_BR[o.tipo]}">●</span> ${esc(dataBr(o.data))} · ${titulo}<small> · ${esc(o.veiculo)}${o.fontes > 1 ? ` (+${o.fontes - 1})` : ''}</small></li>`;
      }).join('');
      m.bindPopup(`<div class="popup"><span class="popup-cat" style="color:${cor}">Crime em rodovia federal · notícias</span>` +
        `<div class="popup-titulo">${esc(nomeTrecho(t))}</div>` +
        `<div>${t.total} ${t.total === 1 ? 'notícia' : 'notícias'} de violência no período · ${tipos}</div>` +
        (t.municipios.length ? `<div class="popup-meta">${esc(t.municipios.slice(0, 4).join(', '))}</div>` : '') +
        `<ul class="popup-lista">${lista}</ul>` +
        `<div class="popup-meta">${t.kmIni >= 0 ? 'Posição pelo km citado' : 'Posição: ponto da BR mais perto do município citado'} (régua de km da PRF). A PRF não publica crimes por rodovia; a base é a imprensa.</div></div>`, { maxWidth: 340 });
      m.bindTooltip(t.kmIni >= 0 ? `BR-${t.br} · km ${t.kmIni}–${t.kmIni + 10}` : `BR-${t.br}`, { permanent: true, direction: 'right', offset: [lado, 0], className: 'rotulo-br' + (top.has(t) ? '' : ' rotulo-prf-extra') });
      this.layerBrs.addLayer(m);
    }
  }

  protected valorPonto(p: PontoCep): string { return p.tipo === 'cep' ? formatarCep(p.cep) : formatarCoordenada(p.lat, p.lng); }
  protected rotuloPonto(p: PontoCep): string {
    if (p.nomePino) return p.nomePino;
    return p.tipo === 'cep' ? 'CEP ' + formatarCep(p.cep) : p.tipo === 'end' ? 'Endereço ' + (p.logradouro || p.cidade) : 'Coordenada ' + formatarCoordenada(p.lat, p.lng);
  }

  /** "Salvar e monitorar": nome do pino, favoritos e alerta por e-mail. */
  private abrirSalvarPino(p: PontoCep): void {
    this.map.closePopup();
    this.dialog.open(PinoDialogoComponent, { data: p, width: '480px', maxWidth: '96vw', autoFocus: 'dialog' }).afterClosed().subscribe((r) => {
      if (!r?.ok) return;
      this.store.definirStatus('check_circle', r.alerta ? 'Pino salvo nos favoritos e com alerta por e-mail' : 'Pino salvo nos favoritos', 'ok');
    });
  }

  /** Pino do CEP pesquisado com o raio de análise; no CEP novo, o mapa vai até ele e abre a análise. */
  private desenharCep(p: PontoCep | null): void {
    if (!this.map) return;
    this.layerCep.clearLayers();
    this.markerCep = null;
    if (!p) { this.cepDesenhado = ''; return; }
    L.circle([p.lat, p.lng], { radius: RAIO_CEP_KM * 1000, pane: 'paneCepRaio', interactive: false,
      color: '#113366', weight: 1.5, dashArray: '5 6', fillColor: '#113366', fillOpacity: 0.06 }).addTo(this.layerCep);
    const icone = L.divIcon({ className: 'pino-cep', html: '<span></span>', iconSize: [30, 40], iconAnchor: [15, 39], popupAnchor: [0, -36] });
    const m = L.marker([p.lat, p.lng], { icon: icone, pane: 'paneCep', keyboard: true, title: this.rotuloPonto(p), zIndexOffset: 1000, servId: 'cep' });
    m.bindPopup(() => this.popupCep(p), { maxWidth: 360, maxHeight: Math.min(440, Math.max(220, this.alvo().nativeElement.clientHeight - 90)), autoPanPaddingTopLeft: [12, 60] });
    m.addTo(this.layerCep);
    this.markerCep = m;
    const chave = p.tipo + p.cep + '|' + p.em + '|' + p.precisao + '|' + p.lat + ',' + p.lng;
    if (this.cepDesenhado !== chave) {
      this.cepDesenhado = chave;
      this.usuarioMoveu = true;
      this.map.flyTo([p.lat, p.lng], p.precisao === 'cidade' ? 13 : 15, { duration: 0.6 });
      this.map.once('moveend', () => this.abrirPopupCep(false));
    }
  }

  /** Abre a análise do CEP (o chip no topo do mapa também chama, depois de fechada). */
  protected abrirPopupCep(centralizar: boolean): void {
    if (!this.markerCep) return;
    if (centralizar) this.map.flyTo(this.markerCep.getLatLng(), Math.max(this.map.getZoom(), 15), { duration: 0.4 });
    this.markerCep.openPopup();
  }

  /** Análise de segurança do entorno do CEP: notícias no raio, zona vermelha, bairro, cidade e unidade Shopee mais próxima. */
  private popupCep(p: PontoCep): string {
    const a = analisarLocal(p.lat, p.lng, this.store.recentes30());
    const PREC: Record<string, string> = {
      endereco: p.nomePino ? 'Pino salvo nos favoritos' : p.fonte === 'Marcado no mapa' ? 'Pino marcado no mapa' : p.tipo === 'coord' ? 'Pino na coordenada informada' : p.tipo === 'end' ? 'Pino no endereço (OpenStreetMap)' : 'Pino no ponto do CEP',
      rua: 'Pino na rua do CEP (aproximado)',
      bairro: p.tipo === 'end' ? 'Pino aproximado (endereço sem número exato no OpenStreetMap)' : 'Pino no centro do bairro (rua não localizada)', cidade: 'Pino no centro da cidade (endereço não localizado)',
    };
    const tipos = a.porCat.map((c) => `<span class="popup-tag" style="color:${CATEGORIA_POR_ID[c.id]?.cor || '#64748b'}">${esc(CATEGORIA_POR_ID[c.id]?.curto || c.id)} ${fmt(c.qtd)}</span>`).join(' ');
    const ult = a.ultimas.map((o) => `<li><a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener" translate="no">${esc(o.titulo)}</a> <small>(${esc(o.data)}, ${String(o.km).replace('.', ',')} km)</small></li>`).join('');
    const linhas: string[] = [];
    // Zona vermelha: dentro de uma ou a mais próxima
    const zonas = this.store.filtrados().zonas;
    if (zonas.length) {
      const dz = zonas.map((z) => ({ z, km: distanciaKm(p.lat, p.lng, z.lat, z.lng) })).sort((x, y) => x.km - y.km)[0];
      linhas.push(dz.km * 1000 <= dz.z.raio
        ? `<li class="alerta"><b>Dentro da zona vermelha ${dz.z.rank}</b> (índice ${dz.z.indice}/100, ${esc(NOME_NIVEL[dz.z.nivel].toLowerCase())})</li>`
        : `<li>Zona vermelha mais próxima: ${dz.z.rank}ª, a ${String(Math.round(dz.km * 10) / 10).replace('.', ',')} km (índice ${dz.z.indice}/100)</li>`);
    } else linhas.push('<li>Nenhuma zona vermelha nesta cidade com os filtros atuais.</li>');
    // Bairro do CEP
    if (p.bairro) {
      const lista = this.store.bairrosMapa().lista;
      const b = lista.find((x) => normalizar(x.nome) === normalizar(p.bairro));
      const total = lista.reduce((s, x) => s + x.qtd, 0);
      linhas.push(b && b.qtd
        ? `<li>Bairro ${esc(b.nome)}: ${fmt(b.qtd)} ${b.qtd === 1 ? 'ocorrência noticiada' : 'ocorrências noticiadas'} em 12 meses (${total ? Math.round((b.qtd / total) * 100) : 0}% da cidade), ${fmt(b.graves)} ${b.graves === 1 ? 'grave' : 'graves'}</li>`
        : `<li>Bairro ${esc(p.bairro)}: nenhuma ocorrência noticiada com o nome do bairro em 12 meses</li>`);
    }
    // Cidade inteira (oficial)
    const risco = this.store.compilado().risco;
    if (risco?.semNota) linhas.push(`<li>${esc(p.cidade)}: poucas mortes no período para dar nota de violência</li>`);
    else if (risco) linhas.push(`<li>${esc(p.cidade)}: <span>${esc(risco.titulo)}</span> <span>${risco.valor}/100 (${esc(risco.nivel.toLowerCase())}), na comparação com o Brasil</span></li>`);
    // Unidade Shopee mais próxima (quando a camada de unidades já foi carregada)
    const unid = this.unidadesVisiveis().filter((u) => u.origem === 'planilha')
      .map((u) => ({ u, km: distanciaKm(p.lat, p.lng, u.lat, u.lng) })).sort((x, y) => x.km - y.km)[0];
    if (unid) linhas.push(`<li>Unidade Shopee mais próxima: ${esc(unid.u.codigo)} · ${esc(unid.u.nome)}, a ${String(Math.round(unid.km * 10) / 10).replace('.', ',')} km</li>`);
    const end = [p.logradouro, p.bairro].filter(Boolean).map((x) => esc(x)).join(' · ');
    return `<div class="popup popup-cep">` +
      `<span class="popup-cat" style="color:#113366">Análise do local</span> · ` +
      (p.nomePino ? `<span translate="no">${esc(p.nomePino)}</span>` : p.tipo === 'end' ? 'Endereço' : `${p.tipo === 'coord' ? 'Coordenada' : 'CEP'} <span translate="no">${esc(this.valorPonto(p))}</span>`) +
      `<div class="popup-titulo">${end || esc(p.cidade)}</div>` +
      (p.nomePino && p.por ? `<span class="pino-autor">${esc('Adicionado por ' + p.por + ' em ' + dataCurta(p.criadoEm))}</span>` : '') +
      `<div class="popup-meta">${esc(p.cidade)}/${esc(p.uf)} · ${esc(PREC[p.precisao])}</div>` +
      `<div class="perto-unidade"><b>Num raio de ${RAIO_CEP_KM} km · notícias com local preciso</b>` +
      `<div class="perto-numeros"><span><b>${fmt(a.total)}</b>12 meses</span><span><b>${fmt(a.d30)}</b>30 dias</span><span class="${a.graves ? 'grave' : ''}"><b>${fmt(a.graves)}</b>graves (12 meses)</span></div>` +
      (tipos ? `<div class="popup-tags">${tipos}</div>` : '') +
      (ult ? `<ul class="lista-sem-local">${ult}</ul>` : '<small>Nenhuma ocorrência com local preciso no raio em 12 meses.</small>') + `</div>` +
      `<ul class="cep-contexto">${linhas.join('')}</ul>` +
      this.secaoServicos('cep', { titulo: (p.nomePino || [p.logradouro, p.bairro].filter(Boolean).join(', ') || (p.tipo === 'cep' ? 'CEP ' + this.valorPonto(p) : 'Ponto marcado')),
        sub: `${p.cidade}/${p.uf} · ${this.valorPonto(p) || (p.lat.toFixed(5) + ', ' + p.lng.toFixed(5))}`, lat: p.lat, lng: p.lng, uf: p.uf }) +
      `<small class="popup-meta">Graves = homicídio, tiroteio e roubo de carga. A estatística oficial (Sinesp) é por município; no entorno valem as notícias com rua ou bairro identificados.</small>` +
      `<div class="cep-acoes"><button type="button" class="bt-remover-cep">Remover marcação</button>` +
      `<button type="button" class="bt-salvar-pino">${p.nomePino ? 'Editar alerta do pino' : 'Salvar e monitorar'}</button></div>` +
      `</div>`;
  }

  // ---------- Serviços públicos (PM, Polícia Civil, Guarda Municipal, Bombeiros, saúde) ----------

  private pedirServicos(uf: string): void {
    if (!uf || this.ufsPedidas.has(uf)) return;
    this.ufsPedidas.add(uf);
    carregarServicos(uf).then((b) => {
      if (!b) this.ufsPedidas.delete(uf);  // tenta de novo no próximo pedido
      this.servicosPorUf.update((m) => ({ ...m, [uf]: b }));
      // Balão aberto de unidade ou pino: refaz com a lista que acabou de chegar
      const pop = this.map?._popup;
      if (pop?.isOpen?.() && pop._source?.options?.servId) { pop.update(); this.desenharLinhasServicos(pop._source.options.servId); }
    });
  }

  private pontoDaUnidade(u: UnidadeShopee): PontoServicos {
    return { titulo: `${u.codigo} · ${u.nome}`, sub: [u.endereco, [u.cidade, u.uf].filter(Boolean).join('/')].filter(Boolean).join(' · '), lat: u.lat, lng: u.lng, uf: u.uf };
  }

  private pontoPorId(id: string): PontoServicos | null {
    if (id === 'cep') {
      const p = this.store.pontoCepMapa();
      return p ? this.pontosServ.get('cep') || { titulo: 'Ponto marcado', sub: '', lat: p.lat, lng: p.lng, uf: p.uf } : null;
    }
    return this.pontosServ.get(id) || null;
  }

  /** Bloco "Serviços públicos mais próximos" dentro do balão da unidade ou do pino: o mais próximo de cada tipo. */
  private secaoServicos(id: string, ponto: PontoServicos): string {
    this.pontosServ.set(id, ponto);
    if (!this.camadas().servicos) return '';
    const cab = `<div class="perto-unidade perto-servicos"><b>Serviços públicos mais próximos</b>`;
    const bases = this.servicosPorUf();
    if (!(ponto.uf in bases)) { this.pedirServicos(ponto.uf); return cab + `<small>Carregando PM, Polícia Civil, Guarda, Bombeiros e saúde…</small></div>`; }
    const b = bases[ponto.uf];
    if (!b) return cab + `<small>A base de serviços públicos não respondeu agora. Tente abrir o balão de novo.</small></div>`;
    const perto = maisProximos(ponto.lat, ponto.lng, b.itens, 1);
    const cats: CatServico[] = [...CATS_PRINCIPAIS, ...(perto.has('OUTRA_POLICIA') ? ['OUTRA_POLICIA' as CatServico] : [])];
    const linhas = cats.map((c) => {
      const info = CAT_SERVICO[c]; const s = perto.get(c)?.[0];
      return `<li><i style="background:${info.cor}"><span class="mso">${info.icone}</span></i><span class="serv-tipo">${esc(info.curto)}</span>` +
        (s ? `<span class="serv-nome" translate="no">${esc(s.nome)}</span><b class="serv-km">${kmTexto(s.km)}</b>`
          : `<span class="serv-nome serv-sem">nenhum a menos de ${RAIO_MAX_SERVICO_KM} km</span><b></b>`) + `</li>`;
    }).join('');
    return cab + `<ul class="lista-servicos">${linhas}</ul><small>Em linha reta. Pelo caminho, tempo de carro e relatório na janela de detalhes.</small>` +
      `<button type="button" class="bt-servicos" data-serv="${esc(id)}">Distâncias pelo caminho e PDF</button></div>`;
  }

  /** Ícones dos serviços mais próximos de cada unidade visível (um por tipo) e do pino (até três por tipo). */
  private desenharServicos(unidades: UnidadeShopee[], pc: PontoCep | null, bases: Record<string, BaseServicos | null>): void {
    if (!this.map || !this.layerServicos) return;
    this.layerServicos.clearLayers();
    const refs: { ponto: PontoServicos; porCat: number }[] = unidades.slice(0, 80).map((u) => ({ ponto: this.pontoDaUnidade(u), porCat: 1 }));
    if (pc) refs.push({ ponto: { titulo: pc.nomePino || 'ponto marcado', sub: '', lat: pc.lat, lng: pc.lng, uf: pc.uf }, porCat: 3 });
    const vistos = new Map<string, { s: ServicoPerto; ref: PontoServicos }>();
    for (const r of refs) {
      const b = bases[r.ponto.uf]; if (!b) continue;
      for (const lista of maisProximos(r.ponto.lat, r.ponto.lng, b.itens, r.porCat).values()) {
        for (const s of lista) {
          const k = s.cat + s.lat + ',' + s.lng;
          const atual = vistos.get(k);
          if (!atual || atual.s.km > s.km) vistos.set(k, { s, ref: r.ponto });
        }
      }
    }
    for (const { s, ref } of vistos.values()) {
      const info = CAT_SERVICO[s.cat];
      const icone = L.divIcon({ className: 'pino-servico', html: `<span style="background:${info.cor}"><i class="mso">${info.icone}</i></span>`,
        iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] });
      const m = L.marker([s.lat, s.lng], { icon: icone, pane: 'paneServicos', keyboard: false, title: info.curto + ' · ' + s.nome });
      m.bindPopup(`<div class="popup"><span class="popup-cat" style="color:${info.cor}">${esc(info.nome)}</span>${s.h24 ? ' · 24 horas' : ''}` +
        `<div class="popup-titulo" translate="no">${esc(s.nome)}</div>` +
        `<div class="popup-meta">${esc(s.sub)}${s.end ? ' · <span translate="no">' + esc(s.end) + '</span>' : ''}</div>` +
        (s.tel ? `<div>Telefone: <span translate="no">${esc(s.tel)}</span></div>` : '') +
        `<div>A <b>${kmTexto(s.km)}</b> em linha reta de <span translate="no">${esc(ref.titulo)}</span></div>` +
        `<a href="${esc(linkComoChegar(ref.lat, ref.lng, s))}" target="_blank" rel="noopener">Como chegar</a>` +
        (info.tel ? ` · emergência ${info.tel}` : '') +
        `<div class="popup-meta">${s.cat === 'HOSPITAL' || s.cat === 'PRONTO' || s.cat === 'UBS' ? 'Fonte: CNES (Ministério da Saúde)' : 'Fonte: OpenStreetMap'}</div></div>`, { maxWidth: 300 });
      this.layerServicos.addLayer(m);
    }
  }

  /** Linhas tracejadas da unidade (ou do pino) até o mais próximo de cada tipo, enquanto o balão está aberto. */
  private desenharLinhasServicos(id: string): void {
    this.layerLinhasServicos?.clearLayers();
    if (!this.camadas().servicos) return;
    const pt = this.pontoPorId(id); if (!pt) return;
    const b = this.servicosPorUf()[pt.uf]; if (!b) return;
    for (const lista of maisProximos(pt.lat, pt.lng, b.itens, 1).values()) {
      const s = lista[0];
      L.polyline([[pt.lat, pt.lng], [s.lat, s.lng]], { pane: 'paneLinhasServicos', interactive: false, color: CAT_SERVICO[s.cat].cor, weight: 2, opacity: 0.8, dashArray: '4 6' })
        .addTo(this.layerLinhasServicos);
    }
  }

  private abrirServicos(pontos: PontoServicos[]): void {
    const escopo = this.store.escopo() === 'ESTADO' ? (ESTADOS[this.store.uf()]?.nome || this.store.uf()) : `${this.store.cidade()}/${this.store.uf()}`;
    this.map?.closePopup();
    this.dialog.open(ServicosDialogoComponent, { data: { pontos, escopo }, width: '820px', maxWidth: '96vw', autoFocus: false });
  }

  protected abrirServicosUnidades(): void {
    this.abrirServicos(this.exatasVisiveis().map((u) => this.pontoDaUnidade(u)));
  }

  protected alternarModoMarcar(): void { this.modoMarcar.update((v) => !v); }

  /** Pino escolhido no mapa: mesma análise do CEP/coordenada (raio de 1 km, serviços públicos, salvar e monitorar). */
  private marcarPonto(lat: number, lng: number): void {
    this.store.buscarCoordenada(Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, 'Marcado no mapa');
  }

  private popupUnidade(u: UnidadeShopee): string {
    const origem = u.origem === 'planilha' ? 'Local exato (planilha UNIDADES PADRAO)'
      : u.origem === 'cidade' ? 'Aproximado: centro da cidade (sem coordenada na planilha)' : 'Aproximado: centro do estado (sem coordenada na planilha)';
    const analistas = u.analistas.map((a) => `<li>${esc(a.nome || 'Analista')}${a.email ? ' · <a href="mailto:' + esc(a.email) + '">' + esc(a.email) + '</a>' : ''}${a.telefone ? ' · ' + esc(a.telefone) : ''}</li>`).join('');
    const extra = [u.tipo, u.regiao && 'Região ' + u.regiao, u.gestor && 'Gestor: ' + u.gestor].filter(Boolean).map((x) => esc(x as string)).join(' · ');
    return `<span class="popup-cat" style="color:#EE4D2D">Unidade Shopee</span> · ${esc(u.status || 'sem status')}` +
      `<div class="popup-titulo">${esc(u.codigo)} · ${esc(u.nome)}</div>` +
      `<div class="popup-meta">${esc([u.cidade, u.uf].filter(Boolean).join(' / '))}${u.endereco ? ' · ' + esc(u.endereco) : ''}</div>` +
      `${extra}${analistas ? '<ul class="lista-sem-local">' + analistas + '</ul>' : ''}<div class="popup-meta">${origem}</div>` + this.resumoPerto(u);
  }

  /** Ocorrências num raio de 3 km da unidade (só com endereço exato). */
  private resumoPerto(u: UnidadeShopee): string {
    if (u.origem !== 'planilha') return '';
    const p = ocorrenciasPerto(u.lat, u.lng, this.store.recentes30());
    const ult = p.ultimas.map((o) => `<li><a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener" translate="no">${esc(o.titulo)}</a> <small>(${esc(o.data)}, ${String(o.km).replace('.', ',')} km)</small></li>`).join('');
    return `<div class="perto-unidade"><b>Num raio de ${RAIO_UNIDADE_KM} km</b>` +
      `<div class="perto-numeros"><span><b>${fmt(p.h24)}</b>24 h</span><span><b>${fmt(p.d7)}</b>7 dias</span><span><b>${fmt(p.d30)}</b>30 dias</span><span class="${p.graves30 ? 'grave' : ''}"><b>${fmt(p.graves30)}</b>graves (30 dias)</span></div>` +
      (ult ? `<ul class="lista-sem-local">${ult}</ul>` : '<small>Nenhuma ocorrência com local preciso no raio nos últimos 30 dias.</small>') + `</div>`;
  }

  /** Balão da zona vermelha: índice 0–100 (100 = zona mais intensa da cidade), tipos, tendência e últimas notícias. */
  private popupZona(z: Zona, total: number): string {
    const cor = COR_NIVEL[z.nivel];
    const tend = z.anteriores30 ? Math.round(((z.recentes - z.anteriores30) / z.anteriores30) * 100) : null;
    const tendTxt = z.recentes || z.anteriores30
      ? `${fmt(z.recentes)} nos últimos 30 dias` + (tend === null ? '' : ` (${tend > 0 ? '+' : ''}${tend}% vs 30 dias anteriores)`)
      : 'nenhuma nos últimos 60 dias';
    const tipos = z.cats.map((c) => `<span class="popup-tag" style="color:${CATEGORIA_POR_ID[c.id]?.cor || '#64748b'}">${esc(CATEGORIA_POR_ID[c.id]?.curto || c.id)} ${fmt(c.qtd)}</span>`).join(' ');
    const bairros = z.nome && z.nome !== 'Área sem bairro citado'
      ? z.nome.split(', ').map((n) => `<span class="nome-bairro">Bairro ${esc(n)}</span>`).join(' ') : '<small>Área sem bairro citado nas notícias</small>';
    const risco = this.store.compilado().risco;
    const ultimas = (z.ultimas || []).map((o) =>
      `<li><a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener" translate="no">${esc(o.titulo)}</a> <small>(${esc(o.data)})</small></li>`).join('');
    return `<div class="popup popup-zona">` +
      `<div class="zona-topo" style="border-color:${cor}"><span class="zona-rank" style="background:${cor}">${z.rank}</span>` +
      `<div><b>Zona vermelha ${z.rank} de ${total}</b><br><small>${esc(NOME_NIVEL[z.nivel])}</small></div></div>` +
      `<div class="zona-indice"><b style="color:${cor}">${z.indice}</b><span>/100</span>` +
      `<div class="zona-barra"><i style="width:${z.indice}%;background:${cor}"></i></div>` +
      `<small>Concentração de crimes noticiados, com peso maior para homicídio, tiroteio e fatos recentes. 100 = zona mais intensa da cidade.</small></div>` +
      `<div class="zona-bairros">${bairros}</div>` +
      `<div>${fmt(z.qtd)} ocorrências · ${fmt(z.graves)} homicídio/tiroteio · ${tendTxt}</div>` +
      `<div class="popup-tags">${tipos}</div>` +
      (ultimas ? `<b class="zona-sub">Últimas notícias na zona</b><ul class="lista-sem-local">${ultimas}</ul>` : '') +
      (risco?.semNota ? `<small>Cidade inteira: poucas mortes no período para dar nota de violência.</small>`
        : risco ? `<small>Cidade inteira: ${esc(risco.titulo)} ${risco.valor}/100 (${esc(risco.nivel.toLowerCase())}), na comparação com o Brasil.</small>` : '') +
      `</div>`;
  }

  private popupBairro(b: BairroResumo): string {
    const lista = b.ocorrencias.slice().sort((x, y) => y.ts - x.ts);
    const tipos = Object.keys(b.cats).sort((x, y) => b.cats[y] - b.cats[x])
      .map((id) => `<span class="popup-tag" style="color:${CATEGORIA_POR_ID[id].cor}">${esc(CATEGORIA_POR_ID[id].curto)} ${fmt(b.cats[id])}</span>`).join(' ');
    const total = this.store.bairrosMapa().lista.reduce((a, x) => a + x.qtd, 0);
    const corpo = b.qtd
      ? `${fmt(b.qtd)} ocorrências noticiadas (${total ? Math.round((b.qtd / total) * 100) : 0}% da cidade) · ${fmt(b.graves)} graves · ${fmt(b.recentes)} nos últimos 30 dias` +
        `<div class="popup-tags">${tipos}</div><ul class="lista-sem-local">` +
        lista.slice(0, 6).map((o) => `<li><a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener" translate="no">${esc(o.titulo)}</a> <small>(${esc(o.data)})</small></li>`).join('') + '</ul>'
      : 'Nenhuma ocorrência noticiada no período escolhido.';
    const ob = this.camadas().oficial ? this.store.oficialBairros() : null;
    const of = ob?.porBairro.get(b.nome);
    const oficial = ob ? `<div class="popup-oficial"><b>${of ? fmt(of.total) : 0} registros oficiais</b> (${esc(ob.dado.orgao)}, ${esc(ob.dado.periodo)})` +
      (of ? '<ul class="lista-sem-local">' + Object.entries(of.cats).sort((x, y) => y[1] - x[1]).map(([c, n]) => `<li>${esc(NOME_CAT_OFICIAL[c] || c)}: <b>${fmt(n)}</b></li>`).join('') + '</ul>' : '') + '</div>' : '';
    const rel = this.store.relatos()?.conta ? this.store.relatosBairro().get(b.nome) || [] : [];
    const tiposRel = this.store.relatos()?.tipos || {};
    const relatos = rel.length ? `<div class="popup-relatos"><b style="color:#EE4D2D">${fmt(rel.length)} ${rel.length === 1 ? 'relato' : 'relatos'} das equipes Shopee</b> <small>(180 dias)</small><ul class="lista-sem-local">` +
      rel.slice(0, 4).map((r) => `<li>${esc(tiposRel[r.tipo] || r.tipo)} <small>(${esc(r.data.split('-').reverse().join('/'))})</small></li>`).join('') + '</ul></div>' : '';
    return `<div class="popup"><b class="nome-bairro">Bairro ${esc(b.nome)}</b><br>${oficial}${corpo}${relatos}<small>Notícias (complemento) · contorno: ${b.fonte === 'IBGE' ? 'IBGE, Censo 2022 (oficial)' : b.aprox ? 'aproximado pelo ponto do bairro no OpenStreetMap' : 'OpenStreetMap'}</small></div>`;
  }

  /** Cor do bairro pela quantidade relativa (amarelo → vermelho escuro). */
  private corBairro(q: number, max: number): string {
    if (!q) return 'transparent';
    const i = Math.min(ESCALA_BAIRRO.length - 1, Math.floor((Math.sqrt(q) / Math.sqrt(max)) * ESCALA_BAIRRO.length));
    return ESCALA_BAIRRO[i];
  }

  /**
   * Bairros: com contorno do OSM, o bairro é pintado pela quantidade (mapa de calor por bairro);
   * sem contorno, vira um círculo proporcional. Bairros com ocorrência ganham rótulo "Nome (N)".
   */
  private desenharBairros(lista: BairroResumo[], f: ReturnType<PainelStore['filtrados']>): void {
    this.layerBairros.clearLayers();
    this.desenharPontosOficiais(lista.length > 0);
    if (!lista.length) return;
    // Com dado oficial da secretaria, a cor do bairro vem dele; as notícias ficam como complemento no balão
    const ob = this.camadas().oficial ? this.store.oficialBairros() : null;
    const valor = (b: BairroResumo) => (ob ? ob.porBairro.get(b.nome)?.total || 0 : b.qtd);
    const max = Math.max(1, ...lista.map(valor));
    const escuro = this.camadas().mapaEscuro || this.camadas().satelite;
    const rotulo = (b: BairroResumo) => ob ? `${fmt(valor(b))} registros oficiais` : `${fmt(b.qtd)} ocorrências`;
    lista.forEach((b) => {
      const q = valor(b);
      const cor = this.corBairro(q, max);
      let forma: any;
      if (b.aneis) {
        forma = L.polygon(b.aneis, { pane: 'paneBairros', renderer: this.renderer, color: q ? '#7c2d12' : escuro ? '#cbd5e1' : '#475569',
          weight: q ? 1.2 : 0.8, opacity: q ? 0.8 : 0.45, dashArray: q ? null : '3 3', fillColor: cor, fillOpacity: q ? 0.42 : 0 });
      } else if (q) {
        forma = L.circle([b.lat, b.lng], { pane: 'paneBairros', renderer: this.renderer, radius: 150 + 450 * Math.sqrt(q / max),
          color: '#7c2d12', weight: 1, fillColor: cor, fillOpacity: 0.4 });
      }
      if (forma) {
        forma.bindTooltip(`<b>${esc(b.nome)}</b> · ${q ? rotulo(b) : 'sem registro no período'}`, { sticky: true });
        forma.bindPopup(() => this.popupBairro(b));
        forma.on('mouseover', () => forma.setStyle({ weight: 2.5 }));
        forma.on('mouseout', () => forma.setStyle({ weight: q ? 1.2 : 0.8 }));
        this.layerBairros.addLayer(forma);
      }
    });
    // Rótulos: os 8 bairros com mais registros sempre; até 30 só quando o mapa está aproximado
    lista.filter((b) => valor(b)).sort((a, b) => valor(b) - valor(a)).slice(0, 30).forEach((b, i) => {
      const icone = L.divIcon({ className: 'rotulo-bairro' + (i >= 8 ? ' rotulo-extra' : ''), iconSize: null, iconAnchor: [-6, 12],
        html: `<div><i style="background:${ob ? '#113366' : CATEGORIA_POR_ID[b.catTop]?.cor || '#334155'}"></i><span class="nb">${esc(b.nome)}</span> <b>(${fmt(valor(b))})</b></div>` });
      const mk = L.marker([b.lat, b.lng], { icon: icone, riseOnHover: true, title: b.nome, pane: 'paneRotulos' });
      mk.bindPopup(() => this.popupBairro(b));
      this.layerBairros.addLayer(mk);
    });
    // Nome de todos os bairros com contorno (os sem registro também), discreto e só com o mapa aproximado
    lista.filter((b) => b.aneis && !valor(b)).slice(0, 200).forEach((b) => {
      const icone = L.divIcon({ className: 'rotulo-nome-bairro', iconSize: null, iconAnchor: [0, 0], html: `<div>${esc(b.nome)}</div>` });
      this.layerBairros.addLayer(L.marker([b.lat, b.lng], { icon: icone, interactive: false, keyboard: false, pane: 'paneRotulos' }));
    });
    void f;
  }

  /** Crimes contra a vida com local registrado no boletim (secretaria estadual): quadrado vinho. */
  private desenharPontosOficiais(visivel: boolean): void {
    this.layerOficial.clearLayers();
    const ob = this.camadas().oficial && this.camadas().pinos ? this.store.oficialBairros() : null;
    if (!visivel || !ob) return;
    const d = new Date(Date.now() - this.store.periodoDias() * 86400000);
    const limite = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    // Sem filtro, só crimes contra a pessoa viram ponto; tráfico aparece quando o filtro Tráfico está ligado
    const quer = new Set(this.store.categorias().length ? ob.cats : ob.cats.filter((c) => c !== 'trafico'));
    for (const [lat, lng, cat, dia, rub] of ob.dado.pontos) {
      if (!quer.has(cat) || dia < limite) continue;
      const data = `${String(dia % 100).padStart(2, '0')}/${String(Math.floor(dia / 100) % 100).padStart(2, '0')}/${Math.floor(dia / 10000)}`;
      const m = L.marker([lat, lng], { pane: 'paneRotulos', keyboard: false,
        icon: L.divIcon({ className: 'ponto-oficial', iconSize: [9, 9], html: `<div class="${cat}"></div>` }) });
      m.bindPopup(`<div class="popup"><span class="popup-cat" style="color:#7f1d1d">${esc(NOME_CAT_OFICIAL[cat] || cat)}</span> · ${data}` +
        `<div class="popup-titulo">${esc(rub)}</div><div class="popup-meta">Fonte oficial: ${esc(ob.dado.fonte)} (local informado no boletim de ocorrência)</div></div>`);
      this.layerOficial.addLayer(m);
    }
  }

  /** Resumo oficial do município ao clicar no contorno. */
  /** Lista das notícias da cidade que não trazem rua nem bairro reconhecível. */
  private popupSemLocal(lista: Ocorrencia[]): string {
    const itens = lista.slice(0, 15).map((o) =>
      `<li><a href="${esc(urlSegura(o.link))}" target="_blank" rel="noopener" translate="no">${esc(o.titulo)}</a> <small>${esc(o.data)}</small></li>`).join('');
    return `<div class="popup"><b>${esc(this.store.nomeLocal())}: ${fmt(lista.length)} ${lista.length === 1 ? 'notícia' : 'notícias'} sem endereço</b>` +
      `<br><small>A notícia cita a cidade, mas não a rua nem o bairro. O marcador fica no centro da cidade e não indica o local do fato.</small>` +
      `<ul class="lista-sem-local">${itens}</ul>` + (lista.length > 15 ? `<small>Mais ${fmt(lista.length - 15)} na aba Notícias.</small>` : '') + '</div>';
  }

  private popupFronteira(): string {
    const o = this.store.oficial();
    const nome = this.store.nomeLocal();
    let corpo = '<br><small>Estatística oficial indisponível para este local.</small>';
    if (o?.disponivel && o.anos) {
      corpo = '<ul class="lista-sem-local">' + o.eventos.slice(0, 5).map((e) =>
        `<li>${esc(e.nome)}: <b>${e.porAno[2] == null ? '—' : fmt(e.porAno[2])}</b> em ${o.anos![2]}${e.taxa ? ` · 1 a cada ${cadaN(e.taxa)} hab.` : ''}</li>`).join('') +
        `</ul><small>Sinesp · ${esc(o.periodoTresAnos || '')}</small>`;
    }
    return `<div class="popup"><b>${esc(nome)}</b>${corpo}</div>`;
  }

  private renderizar(f: ReturnType<PainelStore['filtrados']>, c: Camadas, coropletico: boolean, bairros: ReturnType<PainelStore['bairrosMapa']>): void {
    if (!this.map) return;
    this.cluster.clearLayers();
    // Com o mapa por taxa ligado, as notícias saem da frente para a leitura do estado ficar limpa
    const mostrarNoticias = !coropletico;
    if (c.pinos && mostrarNoticias) {
      const pinos = this.exatas(f, bairros).map((o) => {
        const m = L.circleMarker([o.lat, o.lng], { renderer: this.renderer, radius: CFG.RAIO_PINO, fillColor: CATEGORIA_POR_ID[o.cat].cor, color: '#fff', weight: 1.5, fillOpacity: 0.95 });
        m.bindPopup(() => this.popup(o));
        return m;
      });
      if (this.cluster.addLayers) this.cluster.addLayers(pinos); else pinos.forEach((p) => this.cluster.addLayer(p));
    }

    // Notícias sem endereço exato: um único marcador no centro da cidade, com a lista. Não marca o local do crime
    // (por isso não entra no calor nem nas zonas); só evita que o mapa de cidades pequenas, cujas notícias
    // raramente trazem a rua, fique vazio. Vale para qualquer município aberto.
    this.layerSemLocal.clearLayers();
    const d = this.store.dados();
    if (c.pinos && mostrarNoticias && this.store.escopo() === 'CIDADE' && d && isFinite(d.centroLat) && isFinite(d.centroLng)) {
      const noBairro = new Set(bairros.peloBairro.map((a) => a.o));
      const sem = f.semLocal.filter((o) => !noBairro.has(o));
      if (sem.length) {
        const icone = L.divIcon({ className: 'marcador-sem-local', iconSize: [0, 0],
          html: `<div><b>${fmt(sem.length)}</b> ${sem.length === 1 ? 'notícia' : 'notícias'} sem endereço</div>` });
        this.layerSemLocal.addLayer(L.marker([d.centroLat, d.centroLng], { pane: 'paneSemLocal', icon: icone, keyboard: false })
          .bindPopup(() => this.popupSemLocal(sem), { maxWidth: 360 }));
      }
    }

    this.desenharBairros(c.bairros && mostrarNoticias && this.store.escopo() === 'CIDADE' ? bairros.lista : [], f);

    this.layerZonas.clearLayers();
    if (c.zonas && mostrarNoticias) {
      f.zonas.slice().reverse().forEach((z) => {
        const cor = COR_NIVEL[z.nivel];
        const txt = () => this.popupZona(z, f.zonas.length);
        this.layerZonas.addLayer(L.circle([z.lat, z.lng], { pane: 'paneZonas', renderer: this.renderer, radius: z.raio, color: cor, weight: 2, fillColor: cor, fillOpacity: z.nivel === 'critica' ? 0.22 : 0.15 }).bindPopup(txt, { maxWidth: 340 }));
        this.layerZonas.addLayer(L.marker([z.lat, z.lng], { pane: 'paneZonasRotulo', icon: L.divIcon({ className: 'rotulo-zona', html: `<div style="background:${cor}">${z.rank}</div>`, iconSize: [24, 24] }), keyboard: false }).bindPopup(txt, { maxWidth: 340 }));
      });
    }

    // Calor: só pontos com local exato (rua, endereço, rodovia). O bairro citado aparece na cor do bairro.
    this.pontosCalor = mostrarNoticias
      ? this.exatas(f, bairros).map((o) => [o.lat!, o.lng!, CATEGORIA_POR_ID[o.cat].peso] as [number, number, number])
      : [];
    this.atualizarCalor();
    this.enquadrar();
  }

  private raioCalorPx(): number {
    const metrosPorPx = (156543.03 * Math.cos((this.map.getCenter().lat * Math.PI) / 180)) / Math.pow(2, this.map.getZoom());
    return Math.max(CFG.RAIO_CALOR_MIN_PX, Math.min(CFG.RAIO_CALOR_MAX_PX, Math.round(CFG.RAIO_CALOR_METROS / metrosPorPx)));
  }

  /** "Máximo" do calor = célula mais densa no zoom atual: um ponto isolado não fica vermelho. */
  private maximoCalor(raio: number): number {
    const celula = Math.max(4, raio / 2), soma: Record<string, number> = {};
    let maior = 0;
    for (const p of this.pontosCalor) {
      const pt = this.map.project([p[0], p[1]]);
      const k = Math.floor(pt.x / celula) + ':' + Math.floor(pt.y / celula);
      soma[k] = (soma[k] || 0) + p[2];
      if (soma[k] > maior) maior = soma[k];
    }
    return Math.max(2, maior);
  }

  private atualizarCalor(): void {
    if (!this.map || typeof L.heatLayer !== 'function') return;
    if (!this.camadas().calor || !this.pontosCalor.length || this.map.getSize().x < 50) {
      if (this.calor && this.map.hasLayer(this.calor)) this.map.removeLayer(this.calor);
      return;
    }
    const raio = this.raioCalorPx();
    const opcoes = { radius: raio, blur: Math.round(raio * 0.85), maxZoom: this.map.getZoom(), max: this.maximoCalor(raio), minOpacity: 0.25,
      gradient: { 0.2: '#3b82f6', 0.45: '#22c55e', 0.65: '#eab308', 0.82: '#f97316', 1.0: '#dc2626' } };
    if (!this.calor) this.calor = L.heatLayer(this.pontosCalor, opcoes);
    if (this.map.hasLayer(this.calor)) {
      this.calor.setOptions(opcoes);
      this.calor.setLatLngs(this.pontosCalor);
    } else {
      // Fora do mapa o plugin não redesenha: guarda opções e pontos e desenha ao entrar
      L.setOptions(this.calor, opcoes);
      this.calor._latlngs = this.pontosCalor;
      this.calor.addTo(this.map);
    }
  }

  // --------------------------------------------------------------------------
  // CONTORNOS E MALHAS DO IBGE (direto do IBGE → servidor como reserva), com cache no navegador
  // --------------------------------------------------------------------------
  private async obterMalha(codigo: string, municipiosDoEstado = false): Promise<any> {
    const chave = 'MALHA_' + codigo + (municipiosDoEstado ? '_MUN' : '');
    const guardada = await CacheDisco.obter<any>(chave);
    if (guardada) return guardada;
    const base = 'https://servicodados.ibge.gov.br/api/v3/malhas/';
    const url = String(codigo).length === 2
      ? base + 'estados/' + codigo + '?formato=application/vnd.geo+json&qualidade=minima' + (municipiosDoEstado ? '&intrarregiao=municipio' : '')
      : base + 'municipios/' + codigo + '?formato=application/vnd.geo+json&qualidade=intermediaria';
    let geo = await fetchComTimeout(url, municipiosDoEstado ? 15000 : undefined).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!(geo?.features?.length) && !municipiosDoEstado) geo = await Servidor.fronteira(codigo);
    if (geo?.features?.length) CacheDisco.salvar(chave, geo);
    return geo;
  }

  private async desenharFronteira(codigo: string, ver: boolean, ehEstado: boolean): Promise<void> {
    const token = ++this.tokenFronteira;
    this.layerFronteira?.clearLayers();
    this.contorno.set(null);
    if (!ver || !codigo || !this.map) return;
    const geo = await this.obterMalha(codigo);
    if (token !== this.tokenFronteira || !geo?.features) return;
    this.contorno.set(ehEstado ? null : geo);
    const cor = ehEstado ? CFG.COR_FRONTEIRA_ESTADO : CFG.COR_FRONTEIRA_CIDADE;
    const camada = L.geoJSON(geo, { pane: 'paneFronteira', interactive: false, style: { stroke: false, fillColor: cor, fillOpacity: ehEstado ? 0.03 : 0.08 } });
    // Só a linha do contorno recebe clique, para não cobrir os pinos e os bairros
    const linha = L.geoJSON(geo, { pane: 'paneZonas', renderer: this.renderer, style: { color: cor, weight: 3, fill: false, dashArray: ehEstado ? null : '6 4' } });
    linha.bindTooltip(() => this.store.nomeLocal() + ' · clique para o resumo oficial', { sticky: true });
    linha.bindPopup(() => this.popupFronteira());
    this.layerFronteira.clearLayers();
    this.layerFronteira.addLayer(camada);
    this.layerFronteira.addLayer(linha);
    const b = camada.getBounds();
    if (!this.usuarioMoveu && b.isValid() && (ehEstado || this.store.filtrados().precisas.length < 3)) {
      this.mover(() => this.map.flyToBounds(b, { padding: [24, 24], duration: 0.6 }));
    }
  }

  /** Quebras por quantis (até 6 faixas) dos valores positivos. */
  private limites(valores: number[]): number[] {
    const v = valores.filter((x) => x > 0).sort((a, b) => a - b);
    if (v.length < 2) return v.length ? [v[0]] : [];
    const n = Math.min(ESCALA.length, Math.max(2, Math.floor(v.length / 3)));
    const r: number[] = [];
    for (let i = 1; i < n; i++) {
      const q = v[Math.min(v.length - 1, Math.floor((i / n) * v.length))];
      if (!r.length || q > r[r.length - 1]) r.push(q);
    }
    return r;
  }

  private async desenharCoropletico(ativoEstado: boolean, uf: string, ev: number, malha: { uf: string; geo: any } | null, vizinhos: boolean): Promise<void> {
    const token = ++this.tokenCoropletico;
    this.layerCoropletico?.clearLayers();
    if (!this.map) return;
    const ativo = ativoEstado || vizinhos;
    if (!ativoEstado && this.ufEnquadradaCoropletico) {
      // Saiu da aba Estado: volta para a cidade aberta
      if (this.store.escopo() === 'CIDADE') {
        this.usuarioMoveu = false;
        this.ultimoEnquadramento = '';
        this.voarParaLocal();
        this.enquadrar();
      }
      this.ufEnquadradaCoropletico = '';
    }
    if (!ativo) return;
    if (!malha || malha.uf !== uf) {
      const geo = await this.obterMalha(ESTADOS[uf].ibge, true);
      if (token === this.tokenCoropletico && geo?.features) this.malhaEstado.set({ uf, geo });
      return; // o efeito roda de novo com a malha carregada
    }
    const p = this.store.panorama()!;
    const r = (vizinhos ? null : p.rankings![ev]) || p.rankings![0];
    const codCidade = this.store.ibgeCidade();
    const limites = this.limites(Object.values(r.valoresTaxa));
    const corDe = (v: number | undefined) => {
      if (!v) return null;
      let i = 0;
      while (i < limites.length && v > limites[i]) i++;
      return ESCALA[i];
    };
    const totais: Record<string, { total: number; anterior: number }> = {};
    [...r.porTotal, ...r.porTaxa, ...r.altas, ...r.quedas].forEach((l) => { if (l.ibge) totais[l.ibge] = l; });
    const camada = L.geoJSON(malha.geo, {
      pane: 'paneCoropletico',
      style: (feat: any) => {
        const cor = corDe(r.valoresTaxa[feat.properties.codarea]);
        if (vizinhos) {
          const propria = String(feat.properties.codarea) === codCidade;
          return { color: '#64748b', weight: 0.7, opacity: 0.6, fillColor: cor || 'transparent', fillOpacity: cor && !propria ? 0.22 : 0 };
        }
        return { color: this.store.escuro() ? '#334155' : '#ffffff', weight: 0.6, fillColor: cor || 'transparent', fillOpacity: cor ? 0.78 : 0 };
      },
      onEachFeature: (feat: any, layer: any) => {
        const cod = String(feat.properties.codarea);
        const mun = municipioPorCodigo(cod);
        const taxa = r.valoresTaxa[cod];
        const t = totais[cod];
        layer.bindTooltip(`<b>${esc(mun?.nome || cod)}</b><br>${taxa ? umACada(taxa) : 'sem registro ou população'}`, { sticky: true, direction: 'top' });
        layer.bindPopup(`<div class="popup"><b>${esc(mun?.nome || cod)}</b><br>${esc(r.evento)}: ${taxa ? umACada(taxa) + ' em 12 meses' : 'sem proporção calculada'}` +
          (t ? `<br>${fmt(t.total)} registros nos últimos 12 meses (antes: ${fmt(t.anterior)})` : '') +
          (mun ? `<br><button class="popup-botao" data-abrir="${esc(uf + '|' + mun.nome)}">Abrir município</button>` : '') + '</div>');
        if (vizinhos && cod === codCidade) { layer.options.interactive = false; return; }
        layer.on('mouseover', () => layer.setStyle({ weight: 2, color: '#0f172a' }));
        layer.on('mouseout', () => camada.resetStyle(layer));
      },
    });
    this.layerCoropletico.addLayer(camada);
    // Ao abrir a aba Estado, mostra o estado inteiro
    if (ativoEstado && this.ufEnquadradaCoropletico !== uf && camada.getBounds().isValid()) {
      this.ufEnquadradaCoropletico = uf;
      this.mover(() => this.map.flyToBounds(camada.getBounds(), { padding: [16, 16], duration: 0.6 }));
    }
  }
}
