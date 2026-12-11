import { baixarDadosPublicos } from './areas';

/**
 * Crimes nas rodovias federais (BRs): notícias de violência nas BRs de cada estado, publicadas pelo robô
 * robo/crimes_brs.js em dados/brs/<UF>.json. Cada notícia traz a BR, o km (quando citado), o município
 * e um ponto na rodovia (régua de km da PRF). A PRF não publica crimes por rodovia em dados abertos
 * (só acidentes e multas), por isso aqui a base é a imprensa; o dado oficial que existe é o roubo de
 * carga do Sinesp, por estado e sem separar rodovia.
 */
export type TipoBr = 'HOMICIDIO' | 'TIROS' | 'CARGA' | 'ROUBO' | 'SEQUESTRO' | 'TRAFICO' | 'RECUPERACAO' | 'PRISAO';
export interface CrimeBr {
  data: string; br: number; km: number | null; lat: number | null; lng: number | null; tipo: TipoBr;
  precisao: 'KM' | 'CIDADE' | 'UF'; municipio: string; ibge: string; titulo: string; veiculo: string; link: string; fontes: number; orgaos: string;
}
export interface CrimesBrUf { uf: string; atualizado: string; fonte: string; lista: CrimeBr[] }

/** Violência contra pessoas e patrimônio na rodovia (entra na camada e no total). */
export const TIPOS_VIOLENCIA_BR: TipoBr[] = ['HOMICIDIO', 'TIROS', 'SEQUESTRO', 'CARGA', 'ROUBO'];
export const NOME_TIPO_BR: Record<TipoBr, string> = {
  HOMICIDIO: 'Homicídio ou latrocínio', TIROS: 'Tiros e confrontos', SEQUESTRO: 'Sequestro ou reféns',
  CARGA: 'Roubo de carga', ROUBO: 'Assalto e roubo', TRAFICO: 'Tráfico e apreensões', RECUPERACAO: 'Veículo ou carga recuperada', PRISAO: 'Prisão de procurado',
};
export const COR_TIPO_BR: Record<TipoBr, string> = {
  HOMICIDIO: '#7f1d1d', TIROS: '#dc2626', SEQUESTRO: '#9333ea', CARGA: '#ea580c', ROUBO: '#f59e0b', TRAFICO: '#2563eb', RECUPERACAO: '#0d9488', PRISAO: '#64748b',
};
export const ROTULO_PRECISAO_BR = { KM: 'pelo km citado', CIDADE: 'pelo município citado', UF: 'sem km nem município' } as const;

const promessas = new Map<string, Promise<CrimesBrUf | null>>();

/** Arquivo do estado (guardado 1 dia no navegador; o robô atualiza uma vez por dia). */
export function carregarCrimesBr(uf: string): Promise<CrimesBrUf | null> {
  if (!promessas.has(uf)) {
    const p = baixarDadosPublicos(`brs/${uf}.json`, 'CRIMES_BR1_' + uf, 1).then((j) => {
      if (!j?.ocorrencias || !Array.isArray(j.campos)) return null;
      const campos: string[] = j.campos;
      const lista = (j.ocorrencias as any[][]).map((l) => Object.fromEntries(campos.map((c, i) => [c, l[i]])) as unknown as CrimeBr);
      return { uf, atualizado: String(j.atualizado || ''), fonte: String(j.fonte || ''), lista };
    }).catch(() => null);
    p.then((r) => { if (!r) promessas.delete(uf); });
    promessas.set(uf, p);
  }
  return promessas.get(uf)!;
}

/** Notícias dentro do período escolhido no painel. */
export function crimesNoPeriodo(d: CrimesBrUf | null, dias: number): CrimeBr[] {
  if (!d) return [];
  const limite = new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10);
  return d.lista.filter((o) => o.data >= limite);
}

export interface Trecho { br: number; kmIni: number; lat: number; lng: number; total: number; graves: number; tipos: Partial<Record<TipoBr, number>>; municipios: string[]; ultimas: CrimeBr[] }
export interface ResumoBr {
  total: number; acoesPrf: number; porTipo: [TipoBr, number][]; porBr: { br: number; total: number; graves: number }[];
  trechos: Trecho[]; comPonto: number; semPonto: number; ultimas: CrimeBr[];
}

const TRECHO_KM = 10;

/**
 * Resumo do recorte (estado inteiro ou só as notícias da cidade): total de violência, por tipo, por BR e
 * os trechos de 10 km (ou o município, quando a notícia não diz o km) com mais casos.
 */
export function resumirCrimesBr(lista: CrimeBr[]): ResumoBr {
  const violencia = lista.filter((o) => TIPOS_VIOLENCIA_BR.includes(o.tipo));
  const porTipo: Partial<Record<TipoBr, number>> = {};
  violencia.forEach((o) => (porTipo[o.tipo] = (porTipo[o.tipo] || 0) + 1));
  const porBr = new Map<number, { br: number; total: number; graves: number }>();
  const trechos = new Map<string, Trecho>();
  for (const o of violencia) {
    const b = porBr.get(o.br) || { br: o.br, total: 0, graves: 0 };
    b.total++; if (o.tipo === 'HOMICIDIO' || o.tipo === 'TIROS') b.graves++;
    porBr.set(o.br, b);
    if (o.lat == null || o.lng == null) continue;
    const chave = o.km != null ? `${o.br}|km${Math.floor(o.km / TRECHO_KM) * TRECHO_KM}` : `${o.br}|${o.ibge || o.lat + ',' + o.lng}`;
    let t = trechos.get(chave);
    if (!t) { t = { br: o.br, kmIni: o.km != null ? Math.floor(o.km / TRECHO_KM) * TRECHO_KM : -1, lat: o.lat, lng: o.lng, total: 0, graves: 0, tipos: {}, municipios: [], ultimas: [] }; trechos.set(chave, t); }
    t.total++; if (o.tipo === 'HOMICIDIO' || o.tipo === 'TIROS') t.graves++;
    t.tipos[o.tipo] = (t.tipos[o.tipo] || 0) + 1;
    if (o.municipio && !t.municipios.includes(o.municipio)) t.municipios.push(o.municipio);
    if (t.ultimas.length < 5) t.ultimas.push(o);
  }
  return {
    total: violencia.length,
    acoesPrf: lista.length - violencia.length,
    porTipo: (Object.entries(porTipo) as [TipoBr, number][]).sort((a, b) => b[1] - a[1]),
    porBr: [...porBr.values()].sort((a, b) => b.total - a.total),
    trechos: [...trechos.values()].sort((a, b) => b.total - a.total || b.graves - a.graves),
    comPonto: violencia.filter((o) => o.lat != null).length,
    semPonto: violencia.filter((o) => o.lat == null).length,
    ultimas: violencia.slice(0, 8),
  };
}

/** Nome do trecho: "BR-116, km 240 a 250" ou "BR-116 em Feira de Santana". */
export function nomeTrecho(t: Trecho): string {
  return t.kmIni >= 0 ? `BR-${t.br}, km ${t.kmIni} a ${t.kmIni + TRECHO_KM}` : `BR-${t.br}` + (t.municipios[0] ? ` em ${t.municipios[0]}` : '');
}

/** "2026-12-08" → "08/12/2026". */
export function dataBr(iso: string): string {
  const [a, m, d] = String(iso || '').split('-');
  return d && m && a ? `${d}/${m}/${a}` : iso;
}
