/**
 * Robô de crimes nas rodovias federais (GitHub Actions, .github/workflows/crimes_brs.yml).
 *
 * Busca no Google Notícias, BR por BR, as notícias de violência nas rodovias federais de todo o Brasil
 * (assalto, roubo de carga, homicídio, tiros, sequestro) e também as ações da PRF (tráfico, veículo
 * roubado recuperado), classifica com o MESMO classificador do servidor (classificarCrimeNLP_, que já
 * descarta política), acha o estado, o município e o km, e põe cada notícia no ponto da BR:
 *   - "BR-116, km 245" → o km 245 da BR-116 na régua da PRF (dados/prf_km.json, coordenadas dos acidentes);
 *   - "na BR-116, em Feira de Santana" → o ponto da BR-116 mais perto da sede de Feira de Santana;
 *   - sem cidade nem km → conta no total da BR no estado, sem ponto no mapa.
 * Notícias do mesmo fato (mesma BR, tipo e lugar em até 2 dias) viram um registro só, com o nº de veículos.
 *
 * Saída: dados/brs/<UF>.json (12 meses, um arquivo por estado) e dados/brs/indice.json.
 * Incremental: a primeira rodada de cada BR busca os 12 meses, mês a mês (o Google Notícias devolve no
 * máximo ~100 itens por busca); depois, só os últimos dias. Notícias com mais de 12 meses saem.
 *
 * Uso: node robo/crimes_brs.js            (variáveis: HISTORICO=1 refaz os 12 meses; BRS=116,101 só essas)
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { criarAmbiente, RAIZ } = require('./ambiente');

const PASTA = process.env.SAIDA || path.join(RAIZ, 'dados', 'brs');
const ARQ_REGUA = process.env.REGUA || path.join(RAIZ, 'dados', 'prf_km.json');
const DIAS = 365;
const DIAS_INCREMENTAL = 4;
const RAIO_CIDADE_KM = 40;     // a BR precisa passar a até 40 km da sede do município citado
const MINUTOS = Number(process.env.MINUTOS || 150);

const { ctx, estat, UrlFetchApp, falhasSeguidasGoogle } = criarAmbiente();
const S = (expr) => vm.runInContext(expr, ctx);
// Teste sem rede: RSS_TESTE=<arquivo .xml> responde toda busca com esse RSS
if (process.env.RSS_TESTE) UrlFetchApp.fetchAll = (l) => l.map(() => ({ getResponseCode: () => 200, getContentText: () => fs.readFileSync(process.env.RSS_TESTE, 'utf8') }));
const normalizar = (t) => S('normalizarTexto_')(t);
const classificar = (t) => S('classificarCrimeNLP_')(t);
const limparHtml = (t) => S('limparHtml_')(t);
const ufsCitadas = (t, n) => S('ufsCitadas_')(t, n);
const ehImprensaLocal = (u, uf) => S('ehImprensaLocal_')(u, uf);
const detectarOrgaos = (t, uf) => S('detectarOrgaos_')(t, uf);
const UFS = Object.keys(S('ESTADOS_BRASIL_METADATA'));

// ---------- Régua de km das BRs (PRF) ----------
if (!fs.existsSync(ARQ_REGUA)) { console.error('Falta dados/prf_km.json: rode antes o robô "Trechos críticos das rodovias federais (PRF)".'); process.exit(1); }
const regua = JSON.parse(fs.readFileSync(ARQ_REGUA, 'utf8')).ufs;   // { UF: { BR: [[km, lat, lng], ...] } }
const ufsDaBr = {};
Object.entries(regua).forEach(([uf, brs]) => Object.entries(brs).forEach(([br, pts]) => {
  if (pts.length >= 3) (ufsDaBr[br] = ufsDaBr[br] || []).push(uf);
}));
const BRS = Object.keys(ufsDaBr).filter((br) => !process.env.BRS || process.env.BRS.split(',').includes(br))
  .sort((a, b) => Number(a) - Number(b));
const br3 = (br) => String(br).padStart(3, '0');
/**
 * Nomes próprios de trechos de BR que a imprensa usa no lugar do número ("assalto na Dutra").
 * ufs limita onde o nome vale (Washington Luiz é BR-040 no RJ, mas SP-310 em São Paulo).
 */
const APELIDOS = [
  { chave: 'dutra', br: '116', ufs: ['SP', 'RJ'], busca: ['Via Dutra', 'Rodovia Presidente Dutra'], re: /\b(via dutra|rodovia presidente dutra|rodovia dutra|na dutra|da dutra)\b/ },
  { chave: 'regis', br: '116', ufs: ['SP', 'PR'], busca: ['Régis Bittencourt'], re: /\bregis bittencourt\b/ },
  { chave: 'fernao-dias', br: '381', ufs: ['SP', 'MG'], busca: ['Fernão Dias'], re: /\bfernao dias\b/ },
  { chave: 'rio-santos', br: '101', ufs: ['RJ', 'SP'], busca: ['Rio-Santos'], re: /\brio santos\b/ },
  { chave: 'rio-teresopolis', br: '116', ufs: ['RJ'], busca: ['Rio-Teresópolis'], re: /\brio teresopolis\b/ },
  { chave: 'washington-luiz', br: '40', ufs: ['RJ'], busca: ['Rodovia Washington Luiz', 'Rio-Petrópolis'], re: /\b(rodovia washington lui[sz]|rio petropolis)\b/ },
  { chave: 'arco-metropolitano', br: '493', ufs: ['RJ'], busca: ['Arco Metropolitano'], re: /\barco metropolitano\b/ },
  { chave: 'ponte-rio-niteroi', br: '101', ufs: ['RJ'], busca: ['Ponte Rio-Niterói'], re: /\bponte rio niteroi\b/ },
  { chave: 'transamazonica', br: '230', ufs: null, busca: ['Transamazônica'], re: /\btransamazonica\b/ },
].filter((a) => ufsDaBr[a.br] && (!process.env.BRS || process.env.BRS.split(',').includes(a.br)));
/** Alvos de busca: cada BR pelo número e cada apelido. */
const ALVOS = BRS.map((br) => ({ chave: br, br, ufs: ufsDaBr[br], busca: [`BR-${br3(br)}`, `BR ${br3(br)}`], re: new RegExp(`\\bbr\\s?0*${br}\\b`) }))
  .concat(APELIDOS.map((a) => ({ ...a, ufs: (a.ufs || ufsDaBr[a.br]).filter((u) => ufsDaBr[a.br].includes(u)) })));

function distKm(a, b, c, d) {
  const r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
/** Ponto da BR mais perto de (lat, lng) no estado: [km, lat, lng, distância]. */
function pontoMaisPerto(uf, br, lat, lng) {
  let melhor = null;
  for (const p of (regua[uf] || {})[br] || []) {
    const d = distKm(lat, lng, p[1], p[2]);
    if (!melhor || d < melhor[3]) melhor = [p[0], p[1], p[2], d];
  }
  return melhor;
}
/** Ponto do km na BR do estado (aceita até 6 km de diferença, a régua tem buracos). */
function pontoDoKm(uf, br, km) {
  let melhor = null;
  for (const p of (regua[uf] || {})[br] || []) {
    const d = Math.abs(p[0] - km);
    if (d <= 6 && (!melhor || d < melhor[3])) melhor = [p[0], p[1], p[2], d];
  }
  return melhor;
}

// ---------- Municípios de todo o Brasil ----------
const MUN = {};          // nome normalizado → [{ uf, nome, ibge, lat, lng }]
let maiorNome = 1;
UFS.forEach((uf) => S(`listarMunicipiosUF_(${JSON.stringify(uf)})`).forEach((m) => {
  const k = normalizar(m.nome);
  (MUN[k] = MUN[k] || []).push(m);
  maiorNome = Math.max(maiorNome, k.split(' ').length);
}));
const LIGACOES = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'd']);
/** Nomes de município escritos como nome próprio (com maiúscula) no texto. */
function municipiosCitados(texto) {
  const tokens = String(texto).normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Za-z0-9']+/).filter(Boolean);
  const baixos = tokens.map((t) => t.toLowerCase().replace(/'/g, ' ').trim());
  const achados = [];
  for (let i = 0; i < tokens.length; i++) {
    for (let n = Math.min(maiorNome, tokens.length - i); n >= 1; n--) {
      const k = baixos.slice(i, i + n).join(' ');
      if (!MUN[k]) continue;
      const maiusculas = tokens.slice(i, i + n).every((t, j) => /^[A-Z0-9]/.test(t) || (j > 0 && LIGACOES.has(baixos[i + j])));
      if (!maiusculas) continue;
      // "BR-116" não é a cidade "Br"; nem a sigla do estado
      if (i > 0 && /^br$/i.test(tokens[i - 1]) && n === 1) continue;
      achados.push({ nome: k, lista: MUN[k] });
      i += n - 1;
      break;
    }
  }
  return achados;
}

// ---------- Tipos ----------
const RE_ACIDENTE = /\b(acidente|colisao|colide|capot|tomb|atropel|engavet|batida|bateu|saiu da pista|aquaplana)/;
const RE_VIOLENTO_EXPLICITO = /\b(assalt|roubad|roubo|rendid|refem|refens|sequestr|tiro|baleado|executad|esfaque|facada|latrocinio|saque|saquead)/;
const RE_PRISAO_DE_PROCURADO = /\b(procurad[oa]s?|foragid[oa]s?|mandado de prisao|mandados de prisao|recapturad)/;
const RE_DROGA_ARMA = /\b(droga|drogas|maconha|cocaina|crack|skunk|haxixe|entorpecente|trafico|traficante|arma|armas|fuzil|fuzis|municao|municoes|contrabando|cigarros|descaminho|pasta base)/;
const RE_RECUPERACAO = /\b(recuper|localiz|encontrad|apreend|flagra)/;
const RE_VEICULO_ROUBADO = /\b(veiculo|carro|caminhonete|caminhao|carreta|moto|motocicleta|onibus|carga|automovel|picape|suv)s?( \w+){0,2} (roubad|furtad|clonad|adulterad)|\b(registro|alerta|queixa|restricao|ocorrencia) de (roubo|furto)|\bplacas? (clonad|adulterad|falsa)/;
const RE_SEQUESTRO = /\b(sequestr|refem|refens|feito de refem|carcere privado)/;
const RE_CARGA = /\bcargas?\b/;
const RE_ROUBO = /\b(roub|assalt|rendid|saque|saquead|atac)/;
const RE_ASSALTO_NA_HORA = /\b(assalt|rendid|refem|refens|arrastao|emboscada|bandidos armados|criminosos armados)/;

function tipoDaNoticia(textoNorm, categoria) {
  if (categoria === 'BLOQUEIO') return null;
  // "PRF recupera carro roubado na BR": o roubo foi em outro lugar; é ação da polícia, não violência na BR
  if (RE_RECUPERACAO.test(textoNorm) && RE_VEICULO_ROUBADO.test(textoNorm) && !RE_ASSALTO_NA_HORA.test(textoNorm)) return 'RECUPERACAO';
  // "PRF prende procurado por extorsão": captura de foragido, o crime foi em outro lugar
  if (RE_PRISAO_DE_PROCURADO.test(textoNorm) && !RE_ASSALTO_NA_HORA.test(textoNorm) && !/\b(tiro|baleado|troca de tiros)/.test(textoNorm)) return 'PRISAO';
  if (categoria === 'CVLI') return 'HOMICIDIO';
  // Roubo de carga quase sempre rende o motorista ("sequestro de motorista"): conta como roubo de carga
  if (categoria === 'CARGA' || (RE_CARGA.test(textoNorm) && RE_ROUBO.test(textoNorm) && categoria !== 'CONFRONTO')) return 'CARGA';
  if (RE_SEQUESTRO.test(textoNorm)) return 'SEQUESTRO';
  if (categoria === 'CONFRONTO') return 'TIROS';
  if (categoria === 'PATRIMONIO') return 'ROUBO';
  // Operação contra fraude, licitação etc. não entra; só drogas, armas e contrabando
  if (categoria === 'TRAFICO') return RE_DROGA_ARMA.test(textoNorm) ? 'TRAFICO' : RE_SEQUESTRO.test(textoNorm) ? 'SEQUESTRO' : null;
  return null;
}

/** Regras de tipo mudam com o tempo: a notícia guardada é reclassificada pela manchete a cada rodada. */
function reclassificar(o) {
  const norm = normalizar(o.titulo);
  const cls = classificar(o.titulo);
  if (!cls.valido || (RE_ACIDENTE.test(norm) && !RE_VIOLENTO_EXPLICITO.test(norm))) return false;
  const tipo = tipoDaNoticia(norm, cls.categoria);
  if (!tipo) return false;
  o.tipo = tipo;
  return true;
}

// ---------- Rodada anterior ----------
fs.mkdirSync(PASTA, { recursive: true });
let indice = { historico: {} };
try { indice = JSON.parse(fs.readFileSync(path.join(PASTA, 'indice.json'), 'utf8')); indice.historico = indice.historico || {}; } catch (e) { /* primeira rodada */ }
if (process.env.HISTORICO) indice.historico = {};
const limite = Date.now() - DIAS * 86400000;
const porUf = {};        // UF → lista de registros
const CAMPOS = ['data', 'br', 'km', 'lat', 'lng', 'tipo', 'precisao', 'municipio', 'ibge', 'titulo', 'veiculo', 'link', 'fontes', 'orgaos', 'outros'];
UFS.forEach((uf) => {
  porUf[uf] = [];
  try {
    const d = JSON.parse(fs.readFileSync(path.join(PASTA, uf + '.json'), 'utf8'));
    porUf[uf] = (d.ocorrencias || []).map((l) => Object.fromEntries(CAMPOS.map((c, i) => [c, l[i]])))
      .filter((o) => new Date(o.data + 'T12:00:00-03:00').getTime() >= limite)
      .filter(reclassificar);
  } catch (e) { /* estado sem arquivo */ }
});
const vistos = new Set();
const crypto = require('crypto');
const hash = (s) => crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 10);
// 'outros' guarda o resumo (hash) das manchetes de outros jornais juntadas ao mesmo fato, para não contá-las de novo
Object.values(porUf).forEach((l) => l.forEach((o) => { vistos.add(o.link); vistos.add(hash(normalizar(o.titulo))); (o.outros || []).forEach((h) => vistos.add(h)); }));

// ---------- Buscas ----------
const dia = (t) => new Date(t).toISOString().slice(0, 10);
const TERMOS_VIOLENCIA = '(assalto OR assaltado OR assaltantes OR roubo OR "roubo de carga" OR latrocínio OR homicídio OR "morto a tiros" OR baleado OR tiroteio OR sequestro OR arrastão OR emboscada OR refém)';
const TERMOS_PRF = '(PRF OR "Polícia Rodoviária Federal") (preso OR presos OR "carga roubada" OR "veículo roubado" OR "carro roubado" OR tráfico OR droga OR foragido OR armas OR fuzil)';
function buscasDoAlvo(alvo) {
  const nome = '(' + alvo.busca.map((b) => `"${b}"`).join(' OR ') + ')';
  const lista = [];
  if (!indice.historico[alvo.chave]) {
    const agora = Date.now();
    for (let m = 0; m < 12; m++) {
      const fim = agora - m * 30.4 * 86400000, ini = agora - (m + 1) * 30.4 * 86400000;
      lista.push(`${nome} ${TERMOS_VIOLENCIA} after:${dia(ini)} before:${dia(fim + 86400000)}`);
    }
    for (let t = 0; t < 4; t++) {
      const fim = agora - t * 91.3 * 86400000, ini = agora - (t + 1) * 91.3 * 86400000;
      lista.push(`${nome} ${TERMOS_PRF} after:${dia(ini)} before:${dia(fim + 86400000)}`);
    }
  } else {
    lista.push(`${nome} ${TERMOS_VIOLENCIA} when:${DIAS_INCREMENTAL}d`);
    lista.push(`${nome} ${TERMOS_PRF} when:${DIAS_INCREMENTAL}d`);
  }
  return lista.map((q) => ({ url: `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`, method: 'get', muteHttpExceptions: true }));
}

function itensRss(xml) {
  try {
    const ch = S('XmlService').parse(xml).getRootElement().getChild('channel');
    return ch ? ch.getChildren('item') : [];
  } catch (e) { return []; }
}

const est = { itens: 0, semBr: 0, naoCrime: 0, acidente: 0, semUf: 0, aceitas: 0, juntadas: 0, porPrecisao: {} };

/** Lê uma notícia e devolve o registro já com estado, município e ponto (ou null). */
function lerItem(item, alvo) {
  const br = alvo.br;
  const link = item.getChildText('link') || '';
  if (!link || vistos.has(link)) return null;
  const data = new Date(item.getChildText('pubDate') || '');
  if (isNaN(data.getTime()) || data.getTime() < limite) return null;
  const partes = (item.getChildText('title') || '').split(' - ');
  const fonteTag = item.getChild('source');
  const veiculo = (fonteTag ? fonteTag.getText() : '') || (partes.length > 1 ? partes[partes.length - 1].trim() : 'Imprensa');
  const urlFonte = fonteTag && fonteTag.getAttribute('url') ? fonteTag.getAttribute('url').getValue() : '';
  if (partes.length > 1) partes.pop();
  const titulo = partes.join(' - ').trim();
  if (!titulo) return null;
  const tituloNorm = normalizar(titulo);
  if (vistos.has(hash(tituloNorm))) return null;
  est.itens++;
  // O resumo do Google Notícias repete a manchete e traz o nome do jornal: tira o jornal (não é lugar)
  const resumo = limparHtml(item.getChildText('description') || '').split(veiculo).join(' ');
  const texto = `${titulo}. ${resumo}`;
  const norm = normalizar(texto);
  // A BR precisa estar no texto (o Google às vezes devolve só a palavra solta)
  const reBr = alvo.re;
  if (!reBr.test(norm)) { est.semBr++; return null; }
  // Só marca como vista depois de achar a rodovia: a mesma notícia pode vir na busca de outro nome ("Dutra")
  vistos.add(link); vistos.add(hash(tituloNorm));
  const cls = classificar(texto);
  if (!cls.valido) { est.naoCrime++; return null; }
  // Acidente de trânsito (até "homicídio" por atropelamento) fica na camada de acidentes da PRF, salvo se houve assalto ou tiro
  if (RE_ACIDENTE.test(norm) && !RE_VIOLENTO_EXPLICITO.test(norm)) { est.acidente++; return null; }
  const tipo = tipoDaNoticia(norm, cls.categoria);
  if (!tipo) { est.naoCrime++; return null; }

  // km: "km 245", "km 245,5", "quilômetro 245" (o primeiro depois da BR, se houver)
  const posBr = norm.search(reBr);
  const reKm = /\b(?:km|quilometro)\s?(\d{1,4})\b/g;
  let km = null, m;
  while ((m = reKm.exec(norm))) { if (km === null || m.index > posBr) { km = Number(m[1]); if (m.index > posBr) break; } }

  // Estado e município
  const ufsTexto = Object.keys(ufsCitadas(texto, norm)).filter((u) => alvo.ufs.includes(u));
  const ufsJornal = alvo.ufs.filter((u) => ehImprensaLocal(urlFonte, u));
  const candidatos = [];
  for (const c of municipiosCitados(texto)) {
    for (const mun of c.lista) {
      if (!alvo.ufs.includes(mun.uf)) continue;
      const p = pontoMaisPerto(mun.uf, br, mun.lat, mun.lng);
      if (!p || p[3] > RAIO_CIDADE_KM) continue;
      candidatos.push({ mun, p, palavras: c.nome.split(' ').length, pista: (ufsTexto.includes(mun.uf) ? 2 : 0) + (ufsJornal.includes(mun.uf) ? 1 : 0) });
    }
  }
  candidatos.sort((a, b) => b.pista - a.pista || b.palavras - a.palavras || a.p[3] - b.p[3]);
  let uf = null, mun = null, ponto = null, precisao = 'UF';
  if (candidatos.length) {
    mun = candidatos[0].mun; uf = mun.uf;
    const pk = km !== null ? pontoDoKm(uf, br, km) : null;
    if (pk && distKm(pk[1], pk[2], mun.lat, mun.lng) <= 80) { ponto = pk; precisao = 'KM'; }
    else { ponto = candidatos[0].p; precisao = 'CIDADE'; }
  } else {
    const ufs = ufsTexto.length ? ufsTexto : ufsJornal.length ? ufsJornal : alvo.ufs.length === 1 ? alvo.ufs : [];
    if (ufs.length !== 1) { est.semUf++; return null; }
    uf = ufs[0];
    const pk = km !== null ? pontoDoKm(uf, br, km) : null;
    if (pk) { ponto = pk; precisao = 'KM'; }
  }
  est.porPrecisao[precisao] = (est.porPrecisao[precisao] || 0) + 1;
  est.aceitas++;
  return {
    uf,
    reg: {
      data: dia(data.getTime() - 3 * 3600000), br: Number(br), km: precisao === 'KM' ? km : null,
      lat: ponto ? ponto[1] : null, lng: ponto ? ponto[2] : null, tipo, precisao,
      municipio: mun ? mun.nome : '', ibge: mun ? String(mun.ibge) : '', titulo, veiculo, link, fontes: 1,
      orgaos: detectarOrgaos(texto, uf).join(','),
    },
  };
}

/** Mesmo fato contado por vários jornais: mesma BR e tipo, até 2 dias, mesmo município ou km a até 10. */
function mesmoFato(a, b) {
  if (a.br !== b.br || a.tipo !== b.tipo) return false;
  if (Math.abs(new Date(a.data) - new Date(b.data)) > 2 * 86400000) return false;
  if (a.km !== null && b.km !== null) return Math.abs(a.km - b.km) <= 10;
  if (a.ibge && b.ibge) return a.ibge === b.ibge;
  return !a.ibge && !b.ibge && a.km === null && b.km === null;
}
function juntar(uf, r) {
  const lista = porUf[uf];
  const igual = lista.find((o) => mesmoFato(o, r));
  if (!igual) { lista.push(r); return; }
  est.juntadas++;
  igual.fontes = (igual.fontes || 1) + 1;
  igual.outros = (igual.outros || []).concat(hash(normalizar(r.titulo))).slice(-20);
  // Fica o registro com o lugar mais preciso
  const nivel = { KM: 3, CIDADE: 2, UF: 1 };
  if (nivel[r.precisao] > nivel[igual.precisao]) Object.assign(igual, { km: r.km, lat: r.lat, lng: r.lng, precisao: r.precisao, municipio: r.municipio || igual.municipio, ibge: r.ibge || igual.ibge });
}

// ---------- Rodada ----------
const inicio = Date.now();
let feitas = 0, parada = '';
console.log(`${BRS.length} BRs e ${APELIDOS.length} nomes de trecho; ${ALVOS.filter((a) => !indice.historico[a.chave]).length} sem histórico de 12 meses`);
for (const alvo of ALVOS) {
  if (Date.now() - inicio > MINUTOS * 60000) { parada = 'tempo'; break; }
  if (falhasSeguidasGoogle() >= 40) { parada = 'google'; console.log('O Google Notícias parou de responder (limite de acesso). Rodada encerrada.'); break; }
  const pedidos = buscasDoAlvo(alvo);
  const antes = { falhas: estat.googleFalhas, aceitas: est.aceitas };
  const respostas = UrlFetchApp.fetchAll(pedidos);
  let itens = 0;
  respostas.forEach((r) => {
    if (r.getResponseCode() !== 200) return;
    for (const it of itensRss(r.getContentText())) {
      itens++;
      const x = lerItem(it, alvo);
      if (x) juntar(x.uf, x.reg);
    }
  });
  const falhas = estat.googleFalhas - antes.falhas;
  // Histórico só conta como feito se a maior parte das buscas respondeu
  if (!indice.historico[alvo.chave] && falhas <= pedidos.length * 0.2) indice.historico[alvo.chave] = Date.now();
  feitas++;
  console.log(`  ${alvo.busca[0]} (${alvo.ufs.join(',')}): ${pedidos.length} buscas, ${falhas} falhas, ${itens} itens, +${est.aceitas - antes.aceitas} notícias`);
}

// ---------- Gravação ----------
const resumoUfs = {};
const agoraIso = new Date().toISOString();
UFS.forEach((uf) => {
  const lista = porUf[uf].sort((a, b) => (a.data < b.data ? 1 : -1));
  const dado = {
    v: 1, uf, atualizado: agoraIso, dias: DIAS,
    fonte: 'Notícias (Google Notícias e imprensa local), BR por BR; local pelo km citado ou pelo município, na régua de km da PRF',
    tipos: { HOMICIDIO: 'Homicídio ou latrocínio', TIROS: 'Tiros e confrontos', CARGA: 'Roubo de carga', ROUBO: 'Assalto e roubo', SEQUESTRO: 'Sequestro ou reféns', TRAFICO: 'Tráfico e apreensões (PRF)', RECUPERACAO: 'Veículo ou carga roubada recuperada', PRISAO: 'Prisão de procurado' },
    campos: CAMPOS,
    ocorrencias: lista.map((o) => CAMPOS.map((c) => (o[c] === undefined ? null : o[c]))),
  };
  fs.writeFileSync(path.join(PASTA, uf + '.json'), JSON.stringify(dado));
  const porTipo = {};
  lista.forEach((o) => (porTipo[o.tipo] = (porTipo[o.tipo] || 0) + 1));
  resumoUfs[uf] = { total: lista.length, porTipo };
});
indice.atualizado = agoraIso;
indice.ufs = resumoUfs;
indice.rodada = { buscas: feitas, de: ALVOS.length, parada, minutos: Math.round((Date.now() - inicio) / 60000), pedidos: estat.pedidos, google: estat.google, googleFalhas: estat.googleFalhas, ...est };
fs.writeFileSync(path.join(PASTA, 'indice.json'), JSON.stringify(indice));
console.log('Resumo:', JSON.stringify(indice.rodada));
console.log('Por estado:', Object.entries(resumoUfs).map(([u, r]) => `${u} ${r.total}`).join(' · '));
