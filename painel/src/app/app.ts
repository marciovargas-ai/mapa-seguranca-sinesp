import { ehLinkMapa, lerCoordenada } from './core/cep';
import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, signal, untracked, viewChild } from '@angular/core';
import { MatAutocompleteModule, MatAutocompleteSelectedEvent } from '@angular/material/autocomplete';
import { MatBadgeModule } from '@angular/material/badge';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTabsModule } from '@angular/material/tabs';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { definirIdioma, idioma, iniciarTraducao } from './core/i18n';
import { Servidor } from './core/servidor';
import { PrimeiraCargaComponent } from './primeira-carga';
import { TourComponent } from './tour';
import { FaccoesComponent } from './painel/faccoes';
import { AgenteComponent } from './agente';
import { ShopeeComponent } from './shopee';
import { FavoritosComponent } from './favoritos';
import { FontesComponent } from './fontes';
import { RelatosComponent } from './relatos';
import { AlertasComponent } from './alertas';
import { Favoritos } from './core/favoritos';
import { MonitorShopee } from './core/shopee';
import { CATEGORIAS, CFG, ESTADOS, ORGAO_POR_ID, PERIODOS, UFS } from './core/dados';
import { EventoOficial } from './core/modelos';
import { Sugestao, sugerir } from './core/municipios';
import { Aba, PainelStore } from './core/painel.store';
import { cadaN, fmt, gravarLocal, lerLocal } from './core/util';
import { MapaComponent } from './mapa/mapa';
import { DeltaComponent } from './painel/comuns';
import { EstadoComponent } from './painel/estado';
import { GeralComponent } from './painel/geral';
import { NoticiasComponent } from './painel/noticias';
import { OficialComponent } from './painel/oficial';
import { PanoramaComponent } from './painel/panorama';
import { ZonasComponent } from './painel/zonas';

const ABAS: { id: Aba; rotulo: string; icone: string }[] = [
  { id: 'PANORAMA', rotulo: 'Panorama', icone: 'space_dashboard' },
  { id: 'OFICIAL', rotulo: 'Dados oficiais', icone: 'account_balance' },
  { id: 'ESTADO', rotulo: 'Estado', icone: 'map' },
  { id: 'ZONAS', rotulo: 'Zonas', icone: 'crisis_alert' },
  { id: 'FACCOES', rotulo: 'Facções e disputas', icone: 'groups' },
  { id: 'NOTICIAS', rotulo: 'Notícias', icone: 'newspaper' },
];

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PrimeiraCargaComponent, 
    MatToolbarModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatAutocompleteModule, MatSelectModule,
    MatTooltipModule, MatTabsModule, MatButtonToggleModule, MatChipsModule, MatBadgeModule, MatMenuModule,
    MapaComponent, PanoramaComponent, GeralComponent, OficialComponent, EstadoComponent, ZonasComponent, FaccoesComponent, AgenteComponent, ShopeeComponent, FavoritosComponent, NoticiasComponent, DeltaComponent, TourComponent,
  ],
  host: { '[class.arrastando]': 'arrastando()', '(window:resize)': 'aoRedimensionar()' },
  template: `
    <mat-toolbar class="topo">
      <div class="marca">
        <span class="marca-icone"><mat-icon>shield</mat-icon></span>
        <div class="marca-texto"><b>Mapa da Segurança</b><small>{{ store.nomeLocal() }}</small></div>
      </div>

      <mat-form-field class="busca" appearance="outline" subscriptSizing="dynamic">
        <mat-icon matPrefix>search</mat-icon>
        <input #busca matInput placeholder="Município, endereço, CEP ou coordenada" [value]="textoBusca()" (input)="textoBusca.set($any($event.target).value)"
          (keydown.enter)="enter()" [matAutocomplete]="auto" aria-label="Buscar município, endereço, CEP ou coordenada" autocomplete="off" spellcheck="false" />
        <button mat-icon-button matSuffix type="button" class="ajuda-busca" [matMenuTriggerFor]="menuDicaBusca" (click)="$event.stopPropagation()"
          matTooltipClass="dica-busca" aria-label="O que dá para buscar"
          matTooltip="Município ou estado: Campinas, SP
Endereço: Av. Paulista, 1000
CEP: 01310-100 (marca o endereço no mapa)
Coordenada decimal: -23.5505, -46.6333
Graus, minutos e segundos: 23°33'01.8&quot;S 46°38'00.0&quot;W
Graus e minutos: 23°33.03'S 46°38.00'W
Link do Google Maps: cole o endereço da página
O ponto ganha um pino com a análise num raio de 1 km; o X no topo do mapa remove."><mat-icon>help_outline</mat-icon></button>
        <mat-menu #menuDicaBusca="matMenu" class="menu-dica-busca">
          <div class="dica-conteudo" (click)="$event.stopPropagation()">
            <b>O que dá para buscar</b>
            <ul>
              <li><b>Município ou estado:&nbsp;</b>Campinas, SP</li>
              <li><b>Endereço:&nbsp;</b>Av. Paulista, 1000</li>
              <li><b>CEP:&nbsp;</b><span translate="no">01310-100</span> (marca o endereço no mapa)</li>
              <li><b>Coordenada decimal:&nbsp;</b><span translate="no">-23.5505, -46.6333</span></li>
              <li><b>Graus, minutos e segundos:&nbsp;</b><span translate="no">23°33'01.8"S 46°38'00.0"W</span></li>
              <li><b>Graus e minutos:&nbsp;</b><span translate="no">23°33.03'S 46°38.00'W</span></li>
              <li><b>Link do Google Maps:&nbsp;</b>cole o endereço da página</li>
            </ul>
            <small>O ponto ganha um pino com a análise num raio de 1 km; o X no topo do mapa remove. No balão do pino, "Salvar e monitorar" guarda o pino nos favoritos com um nome e liga o alerta por e-mail.</small>
          </div>
        </mat-menu>
        <mat-autocomplete #auto="matAutocomplete" (optionSelected)="escolher($event)" [autoActiveFirstOption]="true">
          @for (s of sugestoes(); track s.rotulo + s.detalhe) {
            <mat-option [value]="s"><span>{{ s.rotulo }}</span> <small class="detalhe">{{ s.detalhe }}</small></mat-option>
          }
        </mat-autocomplete>
      </mat-form-field>

      <mat-form-field class="uf" appearance="outline" subscriptSizing="dynamic">
        <mat-select [value]="store.uf()" (selectionChange)="store.abrirLocal($event.value, 'ESTADO_INTEIRO')" aria-label="Estado" panelWidth="260px">
          <mat-select-trigger>{{ store.uf() }}<span class="nome-uf"> · {{ estados[store.uf()].nome }}</span></mat-select-trigger>
          @for (uf of ufs; track uf) { <mat-option [value]="uf">{{ uf }} · {{ estados[uf].nome }}</mat-option> }
        </mat-select>
      </mat-form-field>

      <button mat-icon-button class="bt-menu-cel" [class.aberto]="menuCel()" aria-label="Menu" [attr.aria-expanded]="menuCel()"
        [matBadge]="naoLidasShopee() > 99 ? '99+' : naoLidasShopee()" [matBadgeHidden]="!naoLidasShopee() || menuCel()" matBadgeSize="small"
        (click)="menuCel.set(!menuCel())"><mat-icon>{{ menuCel() ? 'close' : 'menu' }}</mat-icon></button>
      <div class="acoes" [class.aberta]="menuCel()" (click)="fecharMenuCel($event)">
        <button mat-icon-button matTooltip="Minha localização" aria-label="Minha localização" (click)="localizar()"><mat-icon>my_location</mat-icon></button>
        <button mat-icon-button matTooltip="Atualizar agora" aria-label="Atualizar agora" (click)="store.atualizarAgora()" [class.girando]="store.coletando()"><mat-icon>refresh</mat-icon></button>
        <app-favoritos />
        <button mat-icon-button class="bt-alertas" matTooltip="Meus alertas por e-mail" aria-label="Meus alertas por e-mail" (click)="abrirAlertas()"><mat-icon>mark_email_unread</mat-icon></button>
        <button mat-icon-button class="bt-relatos" matTooltip="Relatos das equipes Shopee" aria-label="Relatos das equipes Shopee" (click)="abrirRelatos()"><mat-icon>campaign</mat-icon></button>
        <button mat-icon-button class="bt-fontes" matTooltip="Saúde das fontes" aria-label="Saúde das fontes" (click)="abrirFontes()"><mat-icon>monitor_heart</mat-icon></button>
        <app-shopee />
        <button mat-icon-button [matTooltip]="store.escuro() ? 'Tema claro' : 'Tema escuro'" aria-label="Alternar tema" (click)="store.definirTema(!store.escuro())">
          <mat-icon>{{ store.escuro() ? 'light_mode' : 'dark_mode' }}</mat-icon>
        </button>
        <button mat-icon-button class="bt-ajuda" matTooltip="Como ler o painel (tour guiado)" aria-label="Como ler o painel" (click)="ajuda()"><mat-icon>help_outline</mat-icon></button>
        <button mat-button class="idioma" [matMenuTriggerFor]="menuIdioma" matTooltip="Idioma" aria-label="Idioma">
          <mat-icon>translate</mat-icon><span translate="no">{{ idioma() === 'en' ? 'EN' : 'PT' }}</span>
        </button>
        <mat-menu #menuIdioma="matMenu">
          <button mat-menu-item (click)="definirIdioma('pt')" translate="no"><mat-icon>{{ idioma() === 'pt' ? 'check' : '' }}</mat-icon>Português (Brasil)</button>
          <button mat-menu-item (click)="definirIdioma('en')" translate="no"><mat-icon>{{ idioma() === 'en' ? 'check' : '' }}</mat-icon>English (US)</button>
        </mat-menu>
      </div>
    </mat-toolbar>

    <main class="corpo" #corpo [style.--largura-painel.px]="larguraPainel()">
      <section class="area-mapa"><app-mapa /></section>
      @if (tourAberto()) { <app-tour (fechar)="fecharTour($event)" /> }
      <app-agente />
      <app-primeira-carga />

      <div class="divisor" role="separator" aria-orientation="vertical" aria-label="Redimensionar painel" tabindex="0"
        (pointerdown)="iniciarArraste($event)" (keydown.arrowleft)="ajustar(40)" (keydown.arrowright)="ajustar(-40)" (dblclick)="larguraPadrao()">
        <span></span>
      </div>

      <section class="painel">
        <header class="painel-topo">
          <div class="linha-titulo">
            <h1>{{ store.nomeLocal() }}
              <button mat-icon-button class="estrela" [class.ativa]="ehFavorito()" (click)="alternarFavorito()"
                [matTooltip]="ehFavorito() ? 'Remover dos favoritos' : 'Salvar nos favoritos'" [attr.aria-label]="ehFavorito() ? 'Remover dos favoritos' : 'Salvar nos favoritos'"
                [attr.aria-pressed]="ehFavorito()"><mat-icon>{{ ehFavorito() ? 'star' : 'star_outline' }}</mat-icon></button>
            </h1>
            <span class="status" [class]="'status ' + store.status().tipo" [title]="store.status().texto">
              <mat-icon [class.girando]="store.status().icone === 'sync'">{{ store.status().icone }}</mat-icon>{{ store.status().texto }}
            </span>
          </div>

          @if (inmet(); as av) {
            <a class="faixa-inmet" [href]="av.aviso.link" target="_blank" rel="noopener" [style.border-left-color]="av.aviso.cor"
              [matTooltip]="av.aviso.descricao || 'Abrir o aviso no site do INMET'">
              <mat-icon [style.color]="av.aviso.cor">thunderstorm</mat-icon>
              <span><b>INMET: {{ av.aviso.evento }}</b> · {{ av.aviso.grau }} · {{ av.quando }}{{ av.mais ? ' · +' + av.mais + (av.mais === 1 ? ' aviso' : ' avisos') : '' }}</span>
              <mat-icon class="abrir">open_in_new</mat-icon>
            </a>
          }
          @if (avisoOficial(); as aviso) {
            <div class="aviso-oficial" role="status">
              <mat-icon>{{ aviso.icone }}</mat-icon>
              <div><b>{{ aviso.titulo }}</b><span>{{ aviso.texto }}</span></div>
            </div>
          } @else {
            <div class="kpis">
              @for (k of kpis(); track k.rotulo) {
                <div class="kpi oficial">
                  <span class="kpi-rotulo" [title]="k.rotulo"><mat-icon>verified</mat-icon>{{ k.rotulo }}</span>
                  <b [style.color]="k.cor || null">{{ k.valor }}</b>
                  <span class="kpi-sub">
                    @if (k.delta) { <app-delta [atual]="k.delta[0]" [anterior]="k.delta[1]" /> }
                    {{ k.sub }}
                  </span>
                </div>
              }
            </div>
          }
        </header>

        <!-- Abaixo dos cartões tudo rola junto (nota, filtros e abas), para sobrar altura em notebooks -->
        <div class="rolagem" #rolagem>
          @if (!avisoOficial()) {
            <p class="fonte-kpis">Sinesp/MJSP (polícias do estado, PRF e PF) · {{ periodoOficial() }}. {{ notaMortes() }} Notícias entram só como complemento.</p>
          }
          @if (filtrosNoticias()) {
            <div class="filtros">
              <mat-button-toggle-group [value]="store.periodoDias()" (change)="store.periodoDias.set($event.value)" aria-label="Período das notícias" hideSingleSelectionIndicator matTooltip="Vale para todas as abas, o mapa e os cartões (no Sinesp, os últimos meses publicados)">
                @for (p of periodos; track p.dias) { <mat-button-toggle [value]="p.dias">{{ p.rotulo }}</mat-button-toggle> }
              </mat-button-toggle-group>
              <mat-chip-set class="categorias" aria-label="Tipos de crime">
                <mat-chip [highlighted]="!store.categorias().length" (click)="store.alternarCategoria('')">Todos</mat-chip>
                @for (c of categorias; track c.id) {
                  <mat-chip [highlighted]="store.categorias().includes(c.id)" (click)="store.alternarCategoria(c.id)" [matTooltip]="c.nome">
                    <i class="ponto" [style.background]="c.cor"></i>{{ c.curto }}
                  </mat-chip>
                }
                @if (orgaoAtivo(); as g) {
                  <mat-chip class="chip-orgao" highlighted (removed)="store.definirOrgao('')">
                    <i class="ponto" [style.background]="g.cor"></i>{{ g.curto }}
                    <button matChipRemove aria-label="Remover filtro de órgão"><mat-icon>cancel</mat-icon></button>
                  </mat-chip>
                }
              </mat-chip-set>
              @if (store.filtrosAtivos()) {
                <button mat-stroked-button class="limpar-filtros" (click)="store.limparFiltros()" matTooltip="Volta para 12 meses, todos os tipos e todos os órgãos">
                  <mat-icon>filter_alt_off</mat-icon>Limpar filtros
                </button>
              }
            </div>
          }

        <mat-tab-group class="abas" [selectedIndex]="indiceAba()" (selectedIndexChange)="trocarAba($event)"
          mat-stretch-tabs="false" mat-align-tabs="start" animationDuration="0ms" [disablePagination]="false">
          @for (a of abas; track a.id) {
            <mat-tab>
              <ng-template mat-tab-label>
                <mat-icon class="icone-aba">{{ a.icone }}</mat-icon>{{ a.rotulo }}
                @if (a.id === 'ZONAS' && contagem().zonas) { <span class="contador">{{ contagem().zonas }}</span> }
                @if (a.id === 'NOTICIAS') { <span class="contador">{{ contagem().noticias }}</span> }
              </ng-template>
              <ng-template matTabContent>
                <div class="conteudo">
                  @switch (a.id) {
                    @case ('PANORAMA') { <app-panorama /> }
                    @case ('OFICIAL') { <app-oficial /> }
                    @case ('ESTADO') { <app-estado /> }
                    @case ('ZONAS') { <app-zonas /> }
                    @case ('FACCOES') { <app-faccoes /> }
                    @case ('NOTICIAS') { <app-geral /><app-noticias /> }
                  }
                </div>
              </ng-template>
            </mat-tab>
          }
        </mat-tab-group>
        </div>
      </section>
    </main>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden; }
    :host.arrastando { cursor: col-resize; user-select: none; }
    .topo { gap: 12px; height: auto; min-height: 60px; padding: 6px 12px; background: var(--mat-sys-surface-container); border-bottom: 1px solid var(--mat-sys-outline-variant);
      flex-wrap: nowrap; position: relative; z-index: 1100; }
    .marca { display: flex; align-items: center; gap: 10px; min-width: 0; flex: none; }
    .marca-icone { width: 38px; height: 38px; border-radius: var(--raio-m); display: grid; place-items: center; background: var(--mat-sys-primary); color: var(--mat-sys-on-primary); }
    .marca-texto { display: flex; flex-direction: column; line-height: 1.2; min-width: 0; }
    .marca-texto b { font: var(--mat-sys-title-medium); }
    .marca-texto small { font: var(--mat-sys-body-small); color: var(--mat-sys-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
    .busca, .uf { --mat-form-field-container-height: 42px; --mat-form-field-container-vertical-padding: 9px; --mat-form-field-filled-with-label-container-padding-top: 9px; }
    .busca { flex: 1; max-width: 520px; min-width: 160px; margin-left: auto; }
    .uf { width: 210px; flex: none; }
    .detalhe { color: var(--mat-sys-on-surface-variant); margin-left: 6px; }
    .acoes { display: flex; flex: none; }
    .bt-menu-cel { display: none; }
    .corpo { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(280px, 1fr) 10px var(--largura-painel, 760px); }
    .area-mapa { position: relative; min-height: 0; }
    .divisor { cursor: col-resize; display: grid; place-items: center; background: var(--mat-sys-surface-container); border-inline: 1px solid var(--mat-sys-outline-variant); touch-action: none; }
    .divisor span { width: 4px; height: 40px; border-radius: 2px; background: var(--mat-sys-outline); opacity: .6; }
    .divisor:hover span, .divisor:focus-visible span { background: var(--mat-sys-primary); opacity: 1; }
    .divisor:focus-visible { outline: none; }
    .painel { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--mat-sys-surface); container: painel / inline-size; }
    .painel-topo { padding: 14px 16px 10px; display: grid; gap: 10px; border-bottom: 1px solid var(--mat-sys-outline-variant); flex: none; }
    .rolagem { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
    .rolagem > .fonte-kpis { margin: 0; padding: 10px 16px 0; }
    .rolagem > .filtros { padding: 0 16px 10px; }
    .linha-titulo { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: space-between; }
    h1 { font: var(--mat-sys-headline-small); margin: 0; display: flex; align-items: center; gap: 2px; }
    .estrela { color: var(--mat-sys-outline); }
    .estrela.ativa { color: #F5A623; }
    .status { display: inline-flex; align-items: center; gap: 4px; font: var(--mat-sys-label-medium); color: var(--mat-sys-on-surface-variant);
      max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .status mat-icon { font-size: 16px; width: 16px; height: 16px; flex: none; }
    .status.ok mat-icon { color: var(--cor-sucesso); }
    .status.erro { color: var(--cor-perigo); }
    .filtros { margin-top: 10px; display: flex; gap: 8px 12px; flex-wrap: wrap; align-items: center; }
    .limpar-filtros { --mat-outlined-button-label-text-color: var(--shopee-laranja); border-color: var(--shopee-laranja) !important; border-radius: 999px; height: 34px; }
    .filtros mat-button-toggle-group { --mat-button-toggle-height: 34px; flex: none; }
    .categorias { --mat-chip-container-height: 30px; }
    .ponto { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    @container painel (max-width: 560px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .kpi { background: var(--mat-sys-surface-container-low); border: 1px solid var(--borda-suave); border-radius: var(--raio-m); padding: 8px 10px; min-width: 0;
      display: flex; flex-direction: column; gap: 1px; }
    .kpi.oficial { border-color: color-mix(in srgb, var(--mat-sys-primary) 45%, var(--mat-sys-outline-variant)); }
    .kpi-rotulo { font: var(--mat-sys-label-medium); color: var(--mat-sys-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 3px; }
    .kpi-rotulo mat-icon { font-size: 14px; width: 14px; height: 14px; color: var(--mat-sys-primary); flex: none; }
    .kpi b { font: var(--mat-sys-headline-small); font-weight: 600; font-variant-numeric: tabular-nums; }
    .kpi-sub { font: var(--mat-sys-body-small); color: var(--mat-sys-on-surface-variant); display: flex; gap: 4px; align-items: center; flex-wrap: wrap; min-height: 20px; }
    .idioma { min-width: 0; padding: 0 8px; font-weight: 600; letter-spacing: .4px; }
    .idioma mat-icon { margin-right: 4px; }
    .faixa-inmet { display: flex; align-items: center; gap: 8px; margin-top: 8px; padding: 6px 10px; border-radius: var(--raio-m); border-left: 4px solid;
      background: var(--mat-sys-surface-container); color: var(--mat-sys-on-surface); text-decoration: none; font: var(--mat-sys-body-small); }
    .faixa-inmet span { flex: 1; min-width: 0; }
    .faixa-inmet mat-icon { flex: none; font-size: 20px; width: 20px; height: 20px; }
    .faixa-inmet .abrir { font-size: 16px; width: 16px; height: 16px; opacity: .6; }
    .aviso-oficial { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: var(--raio-m); margin-top: 10px;
      background: var(--mat-sys-error-container); color: var(--mat-sys-on-error-container); }
    .aviso-oficial div { display: flex; flex-direction: column; gap: 2px; font: var(--mat-sys-body-medium); }
    .fonte-kpis { margin: 6px 0 0; font: var(--mat-sys-body-small); color: var(--mat-sys-on-surface-variant); }
    /* As abas crescem com o conteúdo; quem rola é a caixa .rolagem. A barra das abas gruda no topo ao rolar. */
    .abas ::ng-deep .mat-mdc-tab-header { position: sticky; top: 0; z-index: 3; background: var(--mat-sys-surface); }
    .abas ::ng-deep .mat-mdc-tab-body-wrapper, .abas ::ng-deep .mat-mdc-tab-body-active { overflow: visible; }
    .abas ::ng-deep .mat-mdc-tab-body-content { overflow: visible; height: auto; }
    .conteudo { padding: 14px 16px 24px; }
    .icone-aba { font-size: 18px; width: 18px; height: 18px; margin-right: 6px; }
    .contador { margin-left: 6px; font: var(--mat-sys-label-small); background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container);
      border-radius: 999px; padding: 1px 7px; }
    .girando mat-icon, mat-icon.girando { animation: girar 1s linear infinite; }
    @keyframes girar { to { transform: rotate(360deg); } }

    @media (max-width: 1100px) { .marca-texto small, .nome-uf { display: none; } .uf { width: 92px; } }
    @media (max-width: 900px) {
      :host { height: auto; min-height: 100dvh; overflow: visible; }
      .topo { flex-wrap: wrap; position: sticky; top: 0; }
      .busca { order: 3; flex-basis: 100%; max-width: none; margin-left: 0; }
      .uf { margin-left: auto; }
      .corpo { display: flex; flex-direction: column; }
      .area-mapa { height: 46vh; min-height: 300px; }
      .divisor { display: none; }
      .rolagem { overflow: visible; }
      .abas ::ng-deep .mat-mdc-tab-header { position: static; }
    }
    @media (max-width: 600px) {
      /* Celular: os botões ganham linha própria e quebram em duas se preciso; o idioma vem primeiro, sempre visível */
      /* Celular: os botões ficam num menu (☰) ao lado do estado; aberto, vira uma grade com o nome de cada item */
      .bt-menu-cel { display: inline-flex; order: 2; }
      .bt-menu-cel.aberto { background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); }
      .acoes { display: none; }
      .acoes.aberta { order: 4; flex-basis: 100%; min-width: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px 2px;
        padding: 6px 0 8px; border-top: 1px solid var(--mat-sys-outline-variant); animation: abrir-menu .15s ease-out; }
      .acoes.aberta .idioma { order: -1; }
      .acoes.aberta > button, .acoes.aberta > app-favoritos, .acoes.aberta > app-shopee { justify-self: center; display: flex; flex-direction: column; align-items: center; }
      .acoes.aberta ::ng-deep .mat-mdc-icon-button, .acoes.aberta > .idioma {
        width: 100% !important; min-width: 76px; height: auto !important; padding: 6px 2px 4px !important; border-radius: 12px !important;
        display: flex !important; flex-direction: column; align-items: center; gap: 3px; }
      .acoes.aberta ::ng-deep .mat-mdc-icon-button .mat-mdc-button-persistent-ripple,
      .acoes.aberta ::ng-deep .mat-mdc-icon-button .mat-mdc-button-ripple { border-radius: 12px; }
      .acoes.aberta ::ng-deep .mat-mdc-icon-button::after, .acoes.aberta > .idioma::after {
        content: attr(aria-label); font: var(--mat-sys-label-small); line-height: 1.2; text-align: center; color: var(--mat-sys-on-surface-variant);
        white-space: normal; max-width: 80px; }
      .acoes.aberta > .idioma { font: var(--mat-sys-label-large); }
      .acoes.aberta > .idioma ::ng-deep .mdc-button__label { display: flex; align-items: center; gap: 4px; }
      @keyframes abrir-menu { from { opacity: 0; transform: translateY(-4px); } }
      .uf { margin-left: auto; }
    }
    @media (max-width: 520px) {
      .marca-texto { display: none; }
      .painel-topo { padding: 12px 12px 8px; }
      .rolagem > .fonte-kpis { padding: 8px 12px 0; }
      .rolagem > .filtros { padding: 0 12px 8px; }
      .conteudo { padding: 12px 12px 24px; }
      h1 { font: var(--mat-sys-title-large); }
      .icone-aba { display: none; }
    }
  `,
})
export class App {
  protected readonly store = inject(PainelStore);
  private readonly monitorShopee = inject(MonitorShopee);
  /** Celular: menu (☰) com os botões do topo. */
  protected readonly menuCel = signal(false);
  protected readonly naoLidasShopee = computed(() => this.monitorShopee.naoLidas().length);
  /** Fecha o menu do celular depois de escolher um item que abre outra tela. Idioma, favoritos e Shopee abrem a própria lista e mantêm o menu. */
  protected fecharMenuCel(ev: Event): void {
    const bt = (ev.target as HTMLElement | null)?.closest('button');
    if (!bt || bt.closest('app-favoritos, app-shopee') || bt.classList.contains('idioma')) return;
    this.menuCel.set(false);
  }
  private readonly dialog = inject(MatDialog);
  private readonly corpo = viewChild.required<ElementRef<HTMLElement>>('corpo');
  private readonly busca = viewChild.required<ElementRef<HTMLInputElement>>('busca');
  private readonly rolagem = viewChild.required<ElementRef<HTMLElement>>('rolagem');

  protected readonly abas = ABAS;
  protected readonly ufs = UFS;
  protected readonly estados = ESTADOS;
  protected readonly periodos = PERIODOS;
  protected readonly categorias = CATEGORIAS;
  protected readonly textoBusca = signal('');
  private readonly favoritos = inject(Favoritos);
  /** Campo de busca vazio: mostra os favoritos para abrir com um clique. */
  protected readonly sugestoes = computed<Sugestao[]>(() => {
    const t = this.textoBusca();
    if (t.trim()) return sugerir(t);
    return this.favoritos.rotulos().map((f) => f.nome === 'ESTADO_INTEIRO'
      ? { tipo: 'UF' as const, uf: f.uf, rotulo: '★ ' + f.rotulo, detalhe: f.uf }
      : { tipo: 'MUN' as const, uf: f.uf, nome: f.nome, rotulo: '★ ' + f.rotulo, detalhe: f.uf });
  });
  protected readonly ehFavorito = computed(() =>
    this.favoritos.ehFavorito(this.store.uf(), this.store.escopo() === 'ESTADO' ? 'ESTADO_INTEIRO' : this.store.cidade()));
  protected alternarFavorito(): void {
    this.favoritos.alternar(this.store.uf(), this.store.escopo() === 'ESTADO' ? 'ESTADO_INTEIRO' : this.store.cidade());
  }
  protected readonly arrastando = signal(false);
  protected readonly larguraPainel = signal(this.larguraInicial());

  protected readonly indiceAba = computed(() => ABAS.findIndex((a) => a.id === this.store.aba()));

  /** Ao trocar de aba depois de rolar, a nova aba começa do topo (com a barra das abas visível), não no meio. */
  protected trocarAba(i: number): void {
    this.store.aba.set(this.abas[i].id);
    const caixa = this.rolagem().nativeElement, abas = caixa.querySelector<HTMLElement>('.abas');
    if (!abas || window.innerWidth <= 900) return;
    const topo = abas.getBoundingClientRect().top - caixa.getBoundingClientRect().top + caixa.scrollTop;
    if (caixa.scrollTop > topo) caixa.scrollTop = topo;
  }
  protected readonly filtrosNoticias = computed(() => true);
  protected readonly orgaoAtivo = computed(() => ORGAO_POR_ID[this.store.orgao()] || null);
  protected readonly contagem = computed(() => {
    const f = this.store.filtrados();
    return { zonas: f.zonas.length, noticias: fmt(f.todas.length) };
  });

  /** Mortes violentas do local, com a taxa pelo total e o estado (com e sem mortes por policiais). */
  private readonly mortes = computed(() => {
    const o = this.store.oficial();
    if (!o?.disponivel) return null;
    const pan = this.store.panorama();
    const pop = this.store.populacao();
    const popEstado = pop?.uf === this.store.uf() ? pop.total : pan?.oficial?.populacao || null;
    const estado = this.store.escopo() !== 'ESTADO' && pan?.uf === this.store.uf() && pan.oficial?.eventos?.length && popEstado
      ? { eventos: pan.oficial.eventos, pop: popEstado } : null;
    return mortesViolentas(o.eventos, o.populacao, estado);
  });

  /** Indicadores do topo: só estatística oficial (Sinesp). Notícias ficam nas abas de complemento. */
  protected readonly kpis = computed(() => {
    const o = this.store.oficial();
    if (!o?.disponivel || !o.anos) return [];
    const parcial = o.ultimoMes !== 'dez';
    const ano = o.anos[2];
    const sub = o.rotuloSel ? `${o.rotuloSel} vs ${o.rotuloAnt}` : parcial ? `jan–${o.ultimoMes}/${ano} vs ${o.anos[1]}` : `${ano} vs ${o.anos[1]}`;
    const lista: { rotulo: string; valor: string; sub: string; delta?: [number | null, number | null]; cor?: string }[] = [];
    const m = this.mortes();
    if (!m) return [];
    // Feminicídio entra na soma das mortes e continua com cartão próprio (no Sinesp, o homicídio doloso não o inclui)
    const resto = o.eventos.filter((e) => !m.partes.includes(e) || /^feminic/i.test(e.nome));
    lista.push({ rotulo: m.nome, valor: m.ano == null ? '—' : fmt(m.ano), delta: [m.ano, m.anterior], sub, cor: 'var(--cor-perigo)' });
    if (m.taxa != null) {
      // Proporção na forma "1 a cada N habitantes" (em todo o Brasil): "por 100 mil" confunde em cidades pequenas
      const hab = this.store.escopo() !== 'ESTADO' && o.populacao ? o.populacao : 0;  // população sempre junto da proporção
      lista.push({ rotulo: 'Uma morte violenta a cada', valor: m.taxa > 0 ? cadaN(m.taxa) : '—',
        sub: (m.taxa > 0 ? 'habitantes em 12 meses' : 'nenhuma morte em 12 meses') + (hab ? ` · população ${fmt(hab)}` : '') +
          (m.taxaEstado ? ` · estado: 1 a cada ${cadaN(m.taxaEstado)}` : '') });
    }
    for (const e of resto) {
      if (lista.length >= 4) break;
      const v = e.sel !== undefined ? e.sel : e.porAno[2], a = e.selAnterior !== undefined ? e.selAnterior : e.parcialAnterior;
      lista.push({ rotulo: e.nome, valor: v == null ? '—' : fmt(v), delta: [v, a], sub });
    }
    return lista;
  });

  /** Explica o que entra na contagem de mortes, para bater com os balanços das secretarias. */
  protected readonly notaMortes = computed(() => {
    const m = this.mortes();
    if (!m) return '';
    const nomes = m.partes.map((e) => e.nome.toLowerCase()).join(', ');
    if (m.comIntervencao) return `Mortes violentas intencionais (MVI) = ${nomes}. É a mesma conta do Anuário Brasileiro de Segurança Pública.`;
    const uf = this.store.uf();
    return `Mortes violentas = ${nomes} (o que as secretarias chamam de CVLI). Mortes por intervenção policial não entram: o Sinesp só as publica por estado.` +
      (m.intervEstado && m.mviEstado
        ? ` No estado inteiro (${uf}), as polícias mataram ${fmt(m.intervEstado)} pessoas nesses 12 meses (${Math.round((m.intervEstado / m.mviEstado) * 100)}% das mortes violentas do estado); com elas, o estado passa a ter 1 morte violenta a cada ${cadaN(m.taxaEstadoMvi)} habitantes, que é a conta usada pelo Anuário (MVI).`
        : ' Por isso o total das secretarias e do Anuário (MVI) fica maior.');
  });

  protected readonly periodoOficial = computed(() => {
    const o = this.store.oficial();
    return o?.periodoTresAnos ? `${o.periodoTresAnos} · importado em ${o.importadoEm}` : '';
  });

  /** Aviso no lugar dos indicadores quando o Sinesp ainda carrega ou não respondeu. */
  /** Aviso do INMET mais grave em vigor no local (faixa no topo do painel). */
  protected readonly inmet = computed(() => {
    const l = this.store.inmet()?.avisos || [];
    if (!l.length) return null;
    const aviso = l[0];
    const h = (t: number) => { const d = new Date(t); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`; };
    const quando = aviso.inicio > Date.now() ? 'a partir de ' + h(aviso.inicio) : aviso.fim ? 'até ' + h(aviso.fim) : 'em vigor';
    return { aviso, quando: quando + (this.store.escopo() === 'ESTADO' && aviso.municipiosNoEstado ? ` · ${aviso.municipiosNoEstado} municípios` : ''), mais: l.length - 1 };
  });

  protected readonly avisoOficial = computed(() => {
    const o = this.store.oficial();
    if (o?.disponivel && o.eventos.length) return null;
    if (!o && (this.store.carregando() || !this.store.dados() || this.store.dados()!.vazio))
      return { icone: 'hourglass_top', titulo: 'Carregando estatística oficial', texto: 'Buscando os registros do Sinesp de ' + this.anosJanela() + '…' };
    return { icone: 'report', titulo: 'Estatística oficial indisponível para este local',
      texto: (o?.motivo || 'O servidor não devolveu os dados do Sinesp.') + ' As notícias continuam disponíveis como complemento.' };
  });

  private anosJanela(): string {
    const a = new Date().getFullYear();
    return `${a - 2} a ${a}`;
  }

  protected readonly idioma = idioma;
  /** Troca o idioma da tela e dos próximos e-mails de alerta. */
  protected definirIdioma(i: 'pt' | 'en'): void {
    if (i === idioma()) return;
    definirIdioma(i);
    Servidor.idiomaAlertas(i).catch(() => undefined);
  }

  constructor() {
    // Celular: abrir um local ou um pino (pelos favoritos, por exemplo) fecha o menu ☰
    effect(() => { this.store.uf(); this.store.cidade(); this.store.pontoCep(); untracked(() => this.menuCel.set(false)); });
    iniciarTraducao();
    // No computador o painel ocupa a tela inteira e só as caixas internas rolam. Se algo deslocar a página
    // (rolagem automática dentro do Google Sites), ela volta ao lugar, para o topo nunca ficar escondido.
    const fixas = new Set(['HTML', 'BODY', 'APP-ROOT']);
    document.addEventListener('scroll', (e) => {
      if (window.innerWidth <= 900) return;
      const alvo = (e.target === document ? document.documentElement : e.target) as HTMLElement;
      if (alvo && (fixas.has(alvo.tagName) || alvo.classList?.contains('corpo')) && (alvo.scrollTop || alvo.scrollLeft)) { alvo.scrollTop = 0; alvo.scrollLeft = 0; }
      if (window.scrollY) window.scrollTo(0, 0);
    }, { passive: true, capture: true });
    queueMicrotask(() => {
      this.store.localizar(() => this.store.abrirLocal(CFG.UF_PADRAO, CFG.CIDADE_PADRAO));
      if (lerLocal(CFG.CHAVE_AJUDA_VISTA) !== '1') setTimeout(() => this.ajuda(), 900);
    });
  }

  protected escolher(ev: MatAutocompleteSelectedEvent): void {
    const s = ev.option.value as Sugestao;
    this.textoBusca.set('');
    this.busca().nativeElement.value = '';
    this.busca().nativeElement.blur();
    if (s.tipo === 'CEP') this.store.buscarCep(s.cep!);
    else if (s.tipo === 'COORD') this.store.buscarCoordenada(s.lat!, s.lng!);
    else if (s.tipo === 'END') this.store.buscarEndereco(s.texto!);
    else if (s.tipo === 'LINK') this.store.buscarLink(s.texto!);
    else if (s.tipo === 'UF') this.store.abrirLocal(s.uf!, 'ESTADO_INTEIRO');
    else this.store.abrirLocal(s.uf!, s.nome!);
  }

  protected enter(): void {
    const coord = lerCoordenada(this.textoBusca());
    if (coord) {
      this.textoBusca.set(''); this.busca().nativeElement.value = ''; this.busca().nativeElement.blur();
      this.store.buscarCoordenada(coord.lat, coord.lng);
      return;
    }
    if (ehLinkMapa(this.textoBusca())) {
      const url = this.textoBusca().trim();
      this.textoBusca.set(''); this.busca().nativeElement.value = ''; this.busca().nativeElement.blur();
      this.store.buscarLink(url);
      return;
    }
    const digitos = this.textoBusca().replace(/\D/g, '');
    if (digitos.length === 8 && !this.sugestoes().some((s) => s.tipo !== 'CEP')) {
      this.textoBusca.set('');
      this.store.buscarCep(digitos);
    }
  }

  protected localizar(): void {
    this.store.statusLocalizando();
    this.store.localizar(() => this.store.statusSemLocalizacao());
  }

  /** Como ler o painel: tour que passa por cada parte da tela. */
  protected readonly tourAberto = signal(false);
  protected ajuda(): void { this.tourAberto.set(true); }
  protected abrirRelatos(): void { this.dialog.open(RelatosComponent, { width: '680px', maxWidth: '96vw', autoFocus: false }); }
  protected abrirFontes(): void { this.dialog.open(FontesComponent, { width: '680px', maxWidth: '96vw', autoFocus: false }); }
  protected abrirAlertas(): void { this.dialog.open(AlertasComponent, { width: '640px', maxWidth: '96vw', autoFocus: false }); }
  protected fecharTour(naoMostrar: boolean): void {
    this.tourAberto.set(false);
    if (naoMostrar) gravarLocal(CFG.CHAVE_AJUDA_VISTA, '1');
    // No computador a página não rola: desfaz qualquer deslocamento (evita faixa branca dentro do Google Sites)
    if (window.innerWidth > 900) {
      window.scrollTo(0, 0);
      document.querySelectorAll<HTMLElement>('html, body, app-root, .corpo').forEach((el) => { el.scrollTop = 0; el.scrollLeft = 0; });
    }
  }

  // --------------------------------------------------------------------------
  // Divisor: largura da área de dados (lembrada no navegador)
  // --------------------------------------------------------------------------
  private larguraInicial(): number {
    const salva = Number(lerLocal(CFG.CHAVE_LARGURA));
    return this.limitar(salva || Math.round(window.innerWidth * 0.5));
  }

  /** O mapa nunca fica com menos de 40% da tela (nem menos de 360 px); o painel, nunca menos de 380 px. */
  private limitar(px: number): number {
    const w = window.innerWidth;
    const max = Math.max(380, Math.min(w - 360, Math.round(w * 0.6)));
    return Math.round(Math.min(max, Math.max(380, px)));
  }

  /** Janela mudou de tamanho (ou o Google Sites redimensionou o quadro): reajusta a divisão. */
  protected aoRedimensionar(): void {
    const salva = Number(lerLocal(CFG.CHAVE_LARGURA));
    this.larguraPainel.set(this.limitar(salva || Math.round(window.innerWidth * 0.5)));
  }

  protected iniciarArraste(ev: PointerEvent): void {
    ev.preventDefault();
    const alvo = ev.target as HTMLElement;
    alvo.setPointerCapture?.(ev.pointerId);
    this.arrastando.set(true);
    const mover = (e: PointerEvent) => {
      const r = this.corpo().nativeElement.getBoundingClientRect();
      this.larguraPainel.set(this.limitar(r.right - e.clientX));
    };
    const soltar = () => {
      this.arrastando.set(false);
      gravarLocal(CFG.CHAVE_LARGURA, String(this.larguraPainel()));
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
  }

  protected ajustar(delta: number): void {
    this.larguraPainel.update((l) => this.limitar(l + delta));
    gravarLocal(CFG.CHAVE_LARGURA, String(this.larguraPainel()));
  }

  protected larguraPadrao(): void {
    this.larguraPainel.set(this.limitar(Math.round(window.innerWidth * 0.5)));
    gravarLocal(CFG.CHAVE_LARGURA, String(this.larguraPainel()));
  }
}

/**
 * Mortes violentas a partir dos eventos do Sinesp: homicídio doloso + feminicídio + latrocínio +
 * lesão corporal seguida de morte (CVLI) e, quando o recorte publica, mortes por
 * intervenção de agente do Estado (MVI). Vale para qualquer município ou estado.
 */
/**
 * Soma das mortes violentas do Sinesp. A taxa sai do total dividido pela população (nunca da soma de taxas já
 * arredondadas, que dava 4,5 no cartão e 4,6 no parecer). estado: eventos de 12 meses e população do estado.
 */
function mortesViolentas(eventos: EventoOficial[], populacao?: number | null, estado?: { eventos: EventoOficial[]; pop: number | null } | null) {
  const cvli = eventos.filter((e) => RE_CVLI.test(e.nome));
  const interv = eventos.filter((e) => RE_INTERV.test(e.nome));
  const partes = [...cvli, ...interv];
  if (!cvli.length) return null;
  const somar = (f: (e: EventoOficial) => number | null | undefined) => {
    const v = partes.map(f);
    return v.every((x) => x == null) ? null : v.reduce<number>((a, b) => a + (b || 0), 0);
  };
  const porTaxa = (l: (number | null | undefined)[]) => (l.every((t) => t != null) ? Math.round(l.reduce<number>((a, b) => a + b!, 0) * 10) / 10 : null);
  const total12 = partes.reduce((a, e) => a + (e.total || 0), 0);
  const taxa = populacao ? Math.round((total12 / populacao) * 1e6) / 10 : porTaxa(partes.map((e) => e.taxa));
  // Estado: mesmos crimes do local (sem intervenção quando o local não a tem), pelo total do estado
  let taxaEstado = porTaxa(partes.map((e) => e.taxaEstado));
  let taxaEstadoMvi: number | null = null, intervEstado: number | null = null, mviEstado: number | null = null;
  if (estado?.pop && estado.eventos.length) {
    const doEstado = (re: RegExp) => estado.eventos.filter((e) => re.test(e.nome)).reduce((a, e) => a + (e.total || 0), 0);
    const cvliE = doEstado(RE_CVLI), intE = doEstado(RE_INTERV);
    if (cvliE > 0) {
      taxaEstado = Math.round(((interv.length ? cvliE + intE : cvliE) / estado.pop) * 1e6) / 10;
      if (!interv.length && intE > 0) {
        intervEstado = intE; mviEstado = cvliE + intE;
        taxaEstadoMvi = Math.round((mviEstado / estado.pop) * 1e6) / 10;
      }
    }
  }
  return {
    nome: interv.length ? 'Mortes violentas (MVI)' : 'Mortes violentas (CVLI)',
    partes, comIntervencao: interv.length > 0,
    ano: somar((e) => (e.sel !== undefined ? e.sel : e.porAno[2])), anterior: somar((e) => (e.selAnterior !== undefined ? e.selAnterior : e.parcialAnterior)),
    taxa, taxaEstado, taxaEstadoMvi, intervEstado, mviEstado,
  };
}
const RE_CVLI = /^(homic[ií]dio doloso|feminic[ií]dio|latroc[ií]nio|roubo seguido de morte|les[aã]o corporal seguida de morte)/i;
const RE_INTERV = /^morte por interven/i;
