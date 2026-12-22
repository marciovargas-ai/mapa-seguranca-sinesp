import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { idioma } from './core/i18n';
import { Servidor } from './core/servidor';
import {
  BaseServicos, calcularRotas, CAT_SERVICO, CatServico, carregarServicos, InfoCat, kmTexto, linkComoChegar, maisProximos, RAIO_MAX_SERVICO_KM,
  ServicoPerto, textoFontes,
} from './core/servicos';

/** Um ponto de referência: unidade Shopee, endereço, CEP, coordenada ou pino marcado no mapa. */
export interface PontoServicos { titulo: string; sub: string; lat: number; lng: number; uf: string }
export interface DadosServicosDialogo { pontos: PontoServicos[]; escopo: string }

interface Grupo { cat: InfoCat; itens: ServicoPerto[] }
interface Linha { ponto: PontoServicos; grupos: Grupo[]; faltando: InfoCat[] }

const LIMITE_PONTOS = 40;

/**
 * Serviços públicos mais próximos de um ou mais pontos: tabela por tipo, com distância em linha reta,
 * pelo caminho e tempo de carro, link "Como chegar" e o relatório em PDF (gerado no Drive pelo servidor).
 */
@Component({
  selector: 'app-servicos-dialogo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressBarModule],
  template: `
    <h2 mat-dialog-title class="titulo"><mat-icon>emergency</mat-icon> Serviços públicos mais próximos</h2>
    <mat-dialog-content class="conteudo">
      @if (carregando()) { <mat-progress-bar mode="indeterminate" /> <p class="nota">{{ status() }}</p> }
      @if (erroBase()) { <p class="erro">{{ erroBase() }}</p> }
      @if (cortados) { <p class="nota">Mostrando as {{ limite }} primeiras de {{ dados.pontos.length }} unidades.</p> }
      @for (l of linhas(); track $index) {
        <section class="ponto">
          <h3 translate="no">{{ l.ponto.titulo }}</h3>
          @if (l.ponto.sub) { <div class="sub" translate="no">{{ l.ponto.sub }}</div> }
          <div class="tabela" role="table" aria-label="Serviços públicos mais próximos">
            @for (g of l.grupos; track g.cat.id) {
              @for (s of g.itens; track $index; let primeiro = $first) {
                <div class="linha" role="row" [class.primeiro]="primeiro">
                  <span class="tipo" role="cell">@if (primeiro) { <i class="ic" [style.background]="g.cat.cor"><span class="mso">{{ g.cat.icone }}</span></i> {{ g.cat.curto }} }</span>
                  <span class="nome" role="cell">
                    <b translate="no">{{ s.nome }}</b>
                    <small>{{ s.sub }}@if (s.h24) { · 24 horas }@if (s.tel) { · <span translate="no">{{ s.tel }}</span> }</small>
                    @if (s.end) { <small translate="no">{{ s.end }}</small> }
                  </span>
                  <span class="dist" role="cell">
                    <b>{{ km(s.kmRota ?? s.km) }}</b>
                    <small>@if (s.kmRota != null) { pelo caminho · {{ s.minRota }} min de carro<br>{{ km(s.km) }} em linha reta } @else { em linha reta }</small>
                  </span>
                  <a class="ir" role="cell" [href]="comoChegar(l.ponto, s)" target="_blank" rel="noopener" aria-label="Como chegar"><span class="mso">directions</span><span class="ir-txt">Como chegar</span></a>
                </div>
              }
            }
          </div>
          @if (l.faltando.length) { <p class="nota">Sem registro a menos de {{ raioMax }} km: {{ nomes(l.faltando) }}.</p> }
        </section>
      }
      <div class="emergencia">
        <b>Telefones de emergência</b>
        <span>190 Polícia Militar</span><span>197 Polícia Civil</span><span>153 Guarda Municipal</span><span>193 Bombeiros</span><span>192 SAMU</span>
      </div>
      <p class="fontes">{{ fontes() }} Distância pelo caminho e tempo: OSRM (OpenStreetMap), sem trânsito. Confirme endereço e horário antes de uma emergência.</p>
      @if (mensagem()) { <p class="mensagem" [class.erro]="erroPdf()">{{ mensagem() }}</p> }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Fechar</button>
      @if (urlPdf()) { <a mat-stroked-button [href]="urlPdf()" target="_blank" rel="noopener"><mat-icon>open_in_new</mat-icon> Abrir PDF</a> }
      <button mat-flat-button (click)="gerarPdf()" [disabled]="carregando() || gerando() || !linhas().length">
        <mat-icon>picture_as_pdf</mat-icon> {{ gerando() ? 'Gerando o PDF…' : 'Gerar relatório em PDF' }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    .titulo { display: flex; align-items: center; gap: 8px; }
    .titulo mat-icon { color: #EE4D2D; }
    .conteudo { display: flex; flex-direction: column; gap: 12px; max-height: 70vh; }
    .ponto h3 { margin: 4px 0 0; font-size: 15px; color: #113366; }
    :host-context(.tema-escuro) .ponto h3 { color: #9cc3ff; }
    .sub { font-size: 12px; opacity: .75; margin-bottom: 6px; }
    .tabela { display: flex; flex-direction: column; }
    .linha { display: grid; grid-template-columns: 150px 1fr 190px 44px; gap: 8px; align-items: center; padding: 6px 0; border-top: 1px solid var(--mat-sys-outline-variant); font-size: 13px; }
    .linha:not(.primeiro) { border-top-style: dashed; }
    .tipo { display: flex; align-items: center; gap: 6px; font-weight: 500; }
    .ic { width: 24px; height: 24px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; flex: none; }
    .ic .mso { color: #fff; font-size: 16px; }
    .mso { font-family: 'Material Symbols Outlined'; font-style: normal; line-height: 1; font-size: 20px; }
    .nome { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
    .nome small, .dist small { opacity: .75; font-size: 11.5px; }
    .dist { display: flex; flex-direction: column; text-align: right; }
    .ir { display: inline-flex; align-items: center; justify-content: center; color: #EE4D2D; text-decoration: none; }
    .ir-txt { display: none; }
    .nota { font-size: 12px; opacity: .8; margin: 4px 0; }
    .erro { color: var(--mat-sys-error); }
    .emergencia { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12.5px; background: #FDE7E2; color: #7a2410; border-radius: 8px; padding: 8px 10px; }
    .emergencia b { width: 100%; }
    .fontes { font-size: 11.5px; opacity: .7; margin: 0; }
    .mensagem { font-size: 13px; color: #1b7f3b; margin: 0; }
    .mensagem.erro { color: var(--mat-sys-error); }
    @media (max-width: 600px) {
      .linha { grid-template-columns: 1fr auto; grid-template-areas: 'tipo tipo' 'nome dist' 'ir ir'; }
      .tipo { grid-area: tipo; } .nome { grid-area: nome; } .dist { grid-area: dist; } .ir { grid-area: ir; justify-content: flex-start; gap: 4px; font-size: 12px; }
      .linha:not(.primeiro) .tipo { display: none; }
      .ir-txt { display: inline; }
    }
  `,
})
export class ServicosDialogoComponent implements OnInit {
  protected readonly dados = inject<DadosServicosDialogo>(MAT_DIALOG_DATA);
  protected readonly limite = LIMITE_PONTOS;
  protected readonly cortados = this.dados.pontos.length > LIMITE_PONTOS;
  protected readonly raioMax = RAIO_MAX_SERVICO_KM;
  protected readonly carregando = signal(true);
  protected readonly status = signal('Carregando a base de serviços públicos…');
  protected readonly erroBase = signal('');
  protected readonly linhas = signal<Linha[]>([]);
  protected readonly fontes = signal('');
  protected readonly gerando = signal(false);
  protected readonly urlPdf = signal('');
  protected readonly mensagem = signal('');
  protected readonly erroPdf = signal(false);
  private bases = new Map<string, BaseServicos | null>();

  async ngOnInit(): Promise<void> {
    const pontos = this.dados.pontos.slice(0, LIMITE_PONTOS);
    const porCat = pontos.length === 1 ? 3 : 1;
    for (const uf of new Set(pontos.map((p) => p.uf))) this.bases.set(uf, await carregarServicos(uf));
    const linhas: Linha[] = pontos.map((p) => {
      const b = this.bases.get(p.uf);
      const perto = b ? maisProximos(p.lat, p.lng, b.itens, porCat) : new Map<CatServico, ServicoPerto[]>();
      const grupos = [...perto.entries()].map(([c, itens]) => ({ cat: CAT_SERVICO[c], itens }));
      const faltando = (['PM', 'PC', 'GM', 'BOMBEIROS', 'HOSPITAL', 'PRONTO', 'UBS'] as CatServico[]).filter((c) => !perto.has(c)).map((c) => CAT_SERVICO[c]);
      return { ponto: p, grupos, faltando };
    });
    if (![...this.bases.values()].some(Boolean)) this.erroBase.set('A base de serviços públicos não respondeu. Tente de novo em alguns minutos.');
    this.fontes.set([...new Set([...this.bases.values()].map((b) => textoFontes(b)).filter(Boolean))].join(' · ') + '.');
    this.linhas.set(linhas);
    // Distância pelo caminho: 3 pontos por vez para não sobrecarregar o roteador público
    this.status.set('Calculando a distância pelo caminho e o tempo de carro…');
    let i = 0;
    const proximo = async (): Promise<void> => {
      while (i < linhas.length) {
        const l = linhas[i++];
        if (await calcularRotas(l.ponto.lat, l.ponto.lng, l.grupos.flatMap((g) => g.itens))) {
          // Com o caminho calculado, o mais perto de carro vem primeiro
          l.grupos.forEach((g) => g.itens.sort((a, b) => (a.kmRota ?? a.km * 1.4) - (b.kmRota ?? b.km * 1.4)));
        }
        this.linhas.set([...linhas]);
      }
    };
    await Promise.all([proximo(), proximo(), proximo()]);
    this.carregando.set(false);
  }

  protected km(v: number | undefined): string { return kmTexto(v); }
  protected nomes(l: InfoCat[]): string { return l.map((c) => c.curto).join(', '); }
  protected comoChegar(p: PontoServicos, s: ServicoPerto): string { return linkComoChegar(p.lat, p.lng, s); }

  protected gerarPdf(): void {
    this.gerando.set(true); this.mensagem.set(''); this.erroPdf.set(false);
    const pontos = this.linhas().map((l) => ({
      titulo: l.ponto.titulo, sub: l.ponto.sub, lat: l.ponto.lat, lng: l.ponto.lng,
      faltando: l.faltando.map((c) => c.curto),
      servicos: l.grupos.flatMap((g) => g.itens.map((s) => ({
        cat: s.cat, catNome: g.cat.nome, cor: g.cat.cor, letra: g.cat.letra, nome: s.nome, sub: s.sub, tel: s.tel, end: s.end, h24: s.h24,
        lat: s.lat, lng: s.lng, km: Math.round(s.km * 100) / 100, kmRota: s.kmRota ?? null, minRota: s.minRota ?? null,
      }))),
    }));
    const titulo = pontos.length === 1 ? pontos[0].titulo : `${pontos.length} unidades Shopee · ${this.dados.escopo}`;
    Servidor.relatorioServicos({ titulo, escopo: this.dados.escopo, fontes: this.fontes(), raioMax: RAIO_MAX_SERVICO_KM, pontos }, idioma())
      .then((r) => {
        if (!r?.ok) throw new Error(r?.erro || 'sem resposta do servidor');
        this.urlPdf.set(r.url);
        this.mensagem.set('PDF salvo no Drive, na pasta "Mapa da Segurança - Exportações".');
        window.open(r.url, '_blank', 'noopener');
      })
      .catch((e) => { this.erroPdf.set(true); this.mensagem.set('Não foi possível gerar o PDF: ' + String(e?.message || e)); })
      .finally(() => this.gerando.set(false));
  }
}
