import { idioma } from './i18n';
import { Panorama } from './modelos';

/**
 * Ponte com o Apps Script (google.script.run) em forma de Promise.
 * Fora do Apps Script (testes locais) usa window.__servidorTeste, se existir.
 */
declare const google: any;

function executor(): any {
  if (typeof google !== 'undefined' && google.script && google.script.run) return google.script.run;
  return (window as any).__servidorTeste || null;
}

function chamar<T>(funcao: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = executor();
    if (!run) { reject(new Error('Abra o painel pelo Apps Script')); return; }
    run.withSuccessHandler(resolve).withFailureHandler(reject)[funcao](...args);
  });
}

export const Servidor = {
  cidade: (uf: string, cidade: string, lat: number, lng: number, forcar: boolean | 'materias' | 'historico', desde = 0) =>
    chamar<any>('obterOuAtualizarCidadeNacional', uf, cidade, lat, lng, forcar === 'materias' || forcar === 'historico' ? forcar : forcar === true, desde || 0),
  panorama: (uf: string) => chamar<Panorama>('obterPanoramaEstado', uf),
  bairros: (ibge: string) => chamar<any[]>('obterBairrosCidade', ibge).then((l) => (Array.isArray(l) ? l : []), () => []),
  fogoCruzado: (uf: string, cidade: string) =>
    chamar<any>('obterFogoCruzado', uf, cidade).then((r) => r || null, (e) => ({ configurado: true, erro: String(e?.message || e), itens: [] })),
  agenteStatus: () => chamar<{ configurado: boolean }>('statusAgenteIA'),
  agente: (pergunta: string, contexto: string, conversaId: string, idioma = 'pt') =>
    chamar<{ ok: boolean; resposta?: string; conversaId?: string; erro?: string; configurado?: boolean }>('perguntarAgenteIA', pergunta, contexto, conversaId, idioma),
  exportar: (formato: 'pdf' | 'sheets', titulo: string, local: string, pergunta: string, resposta: string) =>
    chamar<{ ok: boolean; url: string; nome: string }>('exportarRespostaIA', formato, titulo, local, pergunta, resposta),
  relatorioServicos: (dados: object, idioma: string) => chamar<{ ok: boolean; url: string; nome: string; erro?: string }>('gerarRelatorioServicos', dados, idioma),
  unidadesShopee: () => chamar<any>('obterUnidadesShopee', false),
  favoritos: () => chamar<{ ok: boolean; conta: string; favoritos: { uf: string; nome: string }[] | null }>('obterFavoritos'),
  salvarFavoritos: (lista: { uf: string; nome: string }[]) => chamar<any>('salvarFavoritos', lista),
  adicionarPino: (pino: object, alertar: boolean, prazoDias: number) => chamar<any>('adicionarPino', pino, alertar, prazoDias, idioma()),
  removerPino: (id: string) => chamar<any>('removerPino', id),
  alertas: () => chamar<any>('obterAlertas'),
  salvarAlertas: (prefs: object) => chamar<any>('salvarAlertas', { ...prefs, idioma: idioma() }),
  testarAlertas: (prefs: object) => chamar<any>('testarAlertas', { ...prefs, idioma: idioma() }),
  idiomaAlertas: (i: string) => chamar<any>('definirIdiomaAlertas', i),
  relatos: (uf: string, cidade: string) => chamar<any>('obterRelatos', uf, cidade),
  salvarRelato: (r: unknown) => chamar<any>('salvarRelato', r),
  apagarRelato: (id: string) => chamar<any>('apagarRelato', id),
  adicionarFotoRelato: (id: string, foto: unknown) => chamar<any>('adicionarFotoRelato', id, foto),
  fotoRelato: (id: string, n: number) => chamar<any>('obterFotoRelato', id, n),
  resolverLinkMapa: (url: string) => chamar<{ ok: boolean; url?: string; erro?: string }>('resolverLinkMapa', url),
  geocodificar: (texto: string) => chamar<{ lat: number; lng: number; rua: string; bairro: string; cidade: string; uf: string; exato: boolean; formatado: string } | null>('geocodificarEndereco', texto),
  avisosInmet: (uf: string, ibge: string) => chamar<any>('obterAvisosInmet', uf, ibge),
  shopee: (desde: number) => chamar<any>('obterNoticiasShopee', desde || 0),
  fronteira: (codigo: string) =>
    chamar<string>('obterFronteiraIbge', codigo).then((t) => { try { return JSON.parse(t); } catch { return null; } }, () => null),
};
