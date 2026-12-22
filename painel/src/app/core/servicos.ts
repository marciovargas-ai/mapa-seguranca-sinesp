import { baixarDadosPublicos } from './areas';
import { distanciaKm, fetchComTimeout } from './util';

/**
 * Serviços públicos de emergência perto de um ponto (unidades Shopee, pino do CEP):
 * Polícia Militar, Polícia Civil, Guarda Municipal, Corpo de Bombeiros e saúde (hospital, pronto atendimento/UPA, UBS).
 *
 * Base: robô scripts/servicos_publicos.py publica dados/servicos/<UF>.json com o CNES (Ministério da Saúde)
 * e as polícias e bombeiros do OpenStreetMap. A distância pelo caminho e o tempo de carro vêm do OSRM
 * (roteador público do OpenStreetMap), pedidos pelo navegador só quando a pessoa abre o detalhe.
 */
export type CatServico = 'PM' | 'PC' | 'GM' | 'BOMBEIROS' | 'HOSPITAL' | 'PRONTO' | 'UBS' | 'OUTRA_POLICIA';

export interface InfoCat { id: CatServico; nome: string; curto: string; cor: string; icone: string; letra: string; tel: string }

/** Na ordem em que aparecem no balão, na janela e no PDF. */
export const CATS_SERVICO: InfoCat[] = [
  { id: 'PM', nome: 'Polícia Militar', curto: 'PM', cor: '#1d4ed8', icone: 'local_police', letra: 'P', tel: '190' },
  { id: 'PC', nome: 'Polícia Civil (delegacia)', curto: 'Polícia Civil', cor: '#374151', icone: 'shield_person', letra: 'D', tel: '197' },
  { id: 'GM', nome: 'Guarda Municipal', curto: 'Guarda Municipal', cor: '#0f766e', icone: 'security', letra: 'G', tel: '153' },
  { id: 'BOMBEIROS', nome: 'Corpo de Bombeiros', curto: 'Bombeiros', cor: '#b91c1c', icone: 'fire_truck', letra: 'B', tel: '193' },
  { id: 'HOSPITAL', nome: 'Hospital', curto: 'Hospital', cor: '#15803d', icone: 'local_hospital', letra: 'H', tel: '192' },
  { id: 'PRONTO', nome: 'Pronto atendimento / UPA', curto: 'UPA / pronto-socorro', cor: '#c2410c', icone: 'emergency', letra: 'U', tel: '192' },
  { id: 'UBS', nome: 'UBS / posto de saúde', curto: 'UBS', cor: '#65a30d', icone: 'medical_services', letra: 'S', tel: '' },
  { id: 'OUTRA_POLICIA', nome: 'Outras polícias (PF, PRF ou sem tipo no mapa)', curto: 'Outra polícia', cor: '#6b7280', icone: 'local_police', letra: 'O', tel: '' },
];
export const CAT_SERVICO: Record<CatServico, InfoCat> = Object.fromEntries(CATS_SERVICO.map((c) => [c.id, c])) as Record<CatServico, InfoCat>;
/** As cinco que a pessoa pediu primeiro; "outras polícias" só entra quando não há PM nem Polícia Civil por perto. */
export const CATS_PRINCIPAIS: CatServico[] = ['PM', 'PC', 'GM', 'BOMBEIROS', 'HOSPITAL', 'PRONTO', 'UBS'];

export interface ServicoPublico { cat: CatServico; nome: string; lat: number; lng: number; ibge: string; sub: string; tel: string; end: string; h24: boolean }
export interface ServicoPerto extends ServicoPublico { km: number; kmRota?: number; minRota?: number }
export interface BaseServicos { uf: string; atualizadoEm: string; fontes: Record<string, string>; itens: ServicoPublico[] }

/** Até onde procurar o mais próximo de cada tipo (bombeiro e hospital podem ficar em outra cidade). */
export const RAIO_MAX_SERVICO_KM = 60;

const pedidos = new Map<string, Promise<BaseServicos | null>>();

/** Base de serviços do estado (cache de 7 dias no navegador). */
export function carregarServicos(uf: string): Promise<BaseServicos | null> {
  if (!uf) return Promise.resolve(null);
  let p = pedidos.get(uf);
  if (!p) {
    p = baixarDadosPublicos('servicos/' + uf + '.json', 'SERVICOS1_' + uf, 7).then((j) => {
      if (!j?.itens?.length) { pedidos.delete(uf); return null; }
      const itens: ServicoPublico[] = (j.itens as any[]).map((r) => ({ cat: r[0], nome: r[1], lat: r[2], lng: r[3], ibge: r[4], sub: r[5], tel: r[6], end: r[7], h24: !!r[8] }));
      return { uf, atualizadoEm: j.atualizadoEm || '', fontes: j.fontes || {}, itens };
    }, () => { pedidos.delete(uf); return null; });
    pedidos.set(uf, p);
  }
  return p;
}

/** Os `porCat` mais próximos de cada tipo, em linha reta, até RAIO_MAX_SERVICO_KM. */
export function maisProximos(lat: number, lng: number, itens: ServicoPublico[], porCat = 3): Map<CatServico, ServicoPerto[]> {
  const grau = RAIO_MAX_SERVICO_KM / 100;
  const porTipo = new Map<CatServico, ServicoPerto[]>();
  for (const s of itens) {
    if (Math.abs(s.lat - lat) > grau || Math.abs(s.lng - lng) > grau * 1.15) continue;
    const km = distanciaKm(lat, lng, s.lat, s.lng);
    if (km > RAIO_MAX_SERVICO_KM) continue;
    const l = porTipo.get(s.cat);
    if (l) l.push({ ...s, km }); else porTipo.set(s.cat, [{ ...s, km }]);
  }
  const r = new Map<CatServico, ServicoPerto[]>();
  for (const c of CATS_SERVICO) {
    const l = porTipo.get(c.id);
    if (l?.length) r.set(c.id, l.sort((a, b) => a.km - b.km).slice(0, porCat));
  }
  // Outras polícias só ajudam quando não há PM ou Polícia Civil a menos de 10 km
  const pm = r.get('PM')?.[0]?.km ?? 99, pc = r.get('PC')?.[0]?.km ?? 99;
  if (pm < 10 && pc < 10) r.delete('OUTRA_POLICIA');
  return r;
}

/** Distância pelo caminho e tempo de carro (OSRM). Sem resposta em 10 s, fica só a linha reta. */
export async function calcularRotas(lat: number, lng: number, destinos: ServicoPerto[]): Promise<boolean> {
  if (!destinos.length) return false;
  const pontos = [[lng, lat], ...destinos.map((d) => [d.lng, d.lat])].map((p) => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(';');
  try {
    const r = await fetchComTimeout(`https://router.project-osrm.org/table/v1/driving/${pontos}?sources=0&annotations=distance,duration`, 10000);
    if (!r.ok) return false;
    const j = await r.json();
    const dist = j?.distances?.[0], dur = j?.durations?.[0];
    if (!Array.isArray(dist)) return false;
    destinos.forEach((d, i) => {
      const m = dist[i + 1], s = dur?.[i + 1];
      if (typeof m === 'number' && m > 0) d.kmRota = Math.round(m / 100) / 10;
      if (typeof s === 'number' && s > 0) d.minRota = Math.max(1, Math.round(s / 60));
    });
    return true;
  } catch {
    return false;
  }
}

export function linkComoChegar(deLat: number, deLng: number, s: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${deLat},${deLng}&destination=${s.lat},${s.lng}&travelmode=driving`;
}

export function kmTexto(km: number | undefined): string {
  if (km == null) return '';
  return km < 1 ? Math.round(km * 1000) + ' m' : String(Math.round(km * 10) / 10).replace('.', ',') + ' km';
}

/** Texto curto das fontes, para o rodapé do balão e do relatório. */
export function textoFontes(b: BaseServicos | null): string {
  if (!b) return '';
  return [b.fontes['cnes'] && 'Saúde: ' + b.fontes['cnes'], b.fontes['osm'] && 'Polícias, guarda e bombeiros: ' + b.fontes['osm']].filter(Boolean).join(' · ');
}
