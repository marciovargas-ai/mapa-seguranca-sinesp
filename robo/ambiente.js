/**
 * Ambiente do Apps Script para os robôs (GitHub Actions): carrega servidor/*.gs numa VM do Node com
 * UrlFetchApp, Utilities, CacheService etc. simulados. Os arquivos de dados/ do próprio repositório são
 * lidos do disco; o resto vai para a rede (validacao/buscar.js, em paralelo, com limite de tempo).
 * Usado por robo/coletar_noticias.js (notícias por município) e robo/crimes_brs.js (crimes nas BRs).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const RAIZ = path.join(__dirname, '..');

function criarAmbiente() {
  const memoria = {};
  const cacheMem = {};

  // ---------- Rede (com os arquivos de dados/ lidos do disco) ----------
  const estat = { pedidos: 0, google: 0, googleFalhas: 0, porHost: {} };
  let falhasSeguidasGoogle = 0;
  const RE_DADOS = /^https:\/\/(?:cdn\.jsdelivr\.net\/gh\/marciovargas-ai\/mapa-seguranca-sinesp@main|raw\.githubusercontent\.com\/marciovargas-ai\/mapa-seguranca-sinesp\/main)\/dados\/(.+)$/;
  function resposta(r) {
    return { getResponseCode: () => r.code, getContentText: () => r.body, getHeaders: () => ({}), getBlob: () => ({ getDataAsString: () => r.body }) };
  }
  function buscarLote(pedidos) {
    const lista = pedidos.map((p) => (typeof p === 'string' ? { url: p } : p));
    const saida = new Array(lista.length);
    const rede = [];
    lista.forEach((p, i) => {
      const m = RE_DADOS.exec(p.url);
      if (m) {
        const arq = path.join(RAIZ, 'dados', m[1].split('?')[0]);
        saida[i] = fs.existsSync(arq) ? { code: 200, body: fs.readFileSync(arq, 'utf8') } : { code: 404, body: '' };
      } else rede.push(i);
    });
    if (rede.length) {
      rede.forEach((i) => { estat.pedidos++; const h = (lista[i].url.match(/^https?:\/\/([^/]+)/) || [])[1] || '?'; estat.porHost[h] = (estat.porHost[h] || 0) + 1; });
      // Limite duro: um pedido que nunca termina não pode segurar o estado inteiro (RJ travou 50 min em 19/11)
      let respostas;
      try {
        const out = execFileSync('node', [path.join(__dirname, '..', 'validacao', 'buscar.js')], {
          input: JSON.stringify(rede.map((i) => lista[i])), maxBuffer: 1 << 30, env: Object.assign({ TEMPO_MS: '15000' }, process.env),
          timeout: 30000 + 20000 * Math.ceil(rede.length / 20), killSignal: 'SIGKILL',
        });
        respostas = JSON.parse(out.toString());
      } catch (e) {
        console.log(`  ! lote de ${rede.length} pedidos sem resposta no tempo limite (${String(e.code || e.signal || e.message).slice(0, 60)})`);
        respostas = rede.map(() => ({ code: 0, body: '' }));
      }
      respostas.forEach((r, k) => {
        const i = rede[k];
        saida[i] = r;
        if (/news\.google\.com\/rss/.test(lista[i].url)) {
          estat.google++;
          if (r.code === 200) falhasSeguidasGoogle = 0; else { estat.googleFalhas++; falhasSeguidasGoogle++; }
        }
      });
    }
    return saida.map(resposta);
  }
  const UrlFetchApp = {
    fetch: (url, op) => buscarLote([Object.assign({ url }, op || {})])[0],
    fetchAll: (lista) => buscarLote(lista),
  };

  // ---------- Serviços do Apps Script ----------
  function bytesAssinados(buf) { return Array.from(buf).map((b) => (b > 127 ? b - 256 : b)); }
  function formatar(data, tz, padrao) {
    const partes = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(data).forEach((p) => (partes[p.type] = p.value));
    if (partes.hour === '24') partes.hour = '00';
    return padrao.replace(/yyyy|MM|dd|HH|mm|ss/g, (t) => ({ yyyy: partes.year, MM: partes.month, dd: partes.day, HH: partes.hour, mm: partes.minute, ss: partes.second })[t]);
  }
  const Utilities = {
    formatDate: formatar,
    DigestAlgorithm: { MD5: 'md5', SHA_1: 'sha1', SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: (alg, s) => bytesAssinados(crypto.createHash(alg).update(String(s), 'utf8').digest()),
    base64DecodeWebSafe: (s) => bytesAssinados(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
    base64Decode: (s) => bytesAssinados(Buffer.from(s, 'base64')),
    base64Encode: (s) => Buffer.from(typeof s === 'string' ? s : Buffer.from(s)).toString('base64'),
    sleep: () => {},
    newBlob: (s) => ({ getDataAsString: () => String(s), getBytes: () => Buffer.from(String(s)) }),
  };
  const CacheService = { getScriptCache: () => ({
    get: (k) => (k in cacheMem ? cacheMem[k] : null), put: (k, v) => { cacheMem[k] = String(v); }, remove: (k) => { delete cacheMem[k]; },
    getAll: (ks) => { const o = {}; ks.forEach((k) => { if (k in cacheMem) o[k] = cacheMem[k]; }); return o; },
    putAll: (o) => Object.assign(cacheMem, o), removeAll: (ks) => ks.forEach((k) => delete cacheMem[k]),
  }) };
  const props = {};
  const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; }, getProperties: () => props, deleteProperty: (k) => { delete props[k]; } }) };
  const LockService = { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) };
  const geocoder = { setLanguage() { return geocoder; }, setRegion() { return geocoder; }, setBounds() { return geocoder; }, geocode: () => ({ status: 'ZERO_RESULTS', results: [] }) };
  const Maps = { newGeocoder: () => geocoder };

  function parseXml(xml) {
    const raiz = { nome: '#doc', filhos: [], texto: '', attrs: {} };
    const pilha = [raiz];
    const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
    const ent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
    let m;
    while ((m = re.exec(xml))) {
      const topo = pilha[pilha.length - 1];
      if (m[1] !== undefined) topo.texto += m[1];
      else if (m[2]) { if (pilha.length > 1) pilha.pop(); }
      else if (m[3]) {
        const el = { nome: m[3], filhos: [], texto: '', attrs: {} };
        (m[4] || '').replace(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (x, k, y, a, b) => { el.attrs[k] = ent(a !== undefined ? a : b); });
        topo.filhos.push(el);
        if (!m[5]) pilha.push(el);
      } else if (m[6]) topo.texto += ent(m[6]);
    }
    return raiz;
  }
  function envolver(el) {
    return {
      getChild: (n) => { const f = el.filhos.find((c) => c.nome === n); return f ? envolver(f) : null; },
      getChildren: (n) => el.filhos.filter((c) => !n || c.nome === n).map(envolver),
      getChildText: (n) => { const f = el.filhos.find((c) => c.nome === n); return f ? f.texto : null; },
      getText: () => el.texto,
      getName: () => el.nome,
      getAttribute: (n) => (n in el.attrs ? { getValue: () => el.attrs[n] } : null),
    };
  }
  const XmlService = { parse: (xml) => { const d = parseXml(String(xml)); if (!d.filhos.length) throw new Error('XML vazio'); return { getRootElement: () => envolver(d.filhos[0]) }; } };

  // ---------- Carrega o servidor ----------
  const ctx = vm.createContext({
    UrlFetchApp, Utilities, CacheService, PropertiesService, LockService, Maps, XmlService,
    Logger: { log: (s) => { if (process.env.LOG) console.log('  [log]', s); } },
    console, Date, Math, JSON, Set, Map, RegExp, Object, Array, String, Number, Boolean, Error, encodeURIComponent, decodeURIComponent, isNaN, parseInt, parseFloat, Intl,
    MimeType: { PLAIN_TEXT: 'text/plain' }, DriveApp: {}, SpreadsheetApp: {}, ScriptApp: {}, HtmlService: {}, Session: { getScriptTimeZone: () => 'America/Sao_Paulo' },
    ROBO_GITHUB_: true,  // o robô nunca importa do próprio GitHub
  });
  const servidor = path.join(RAIZ, 'servidor');
  for (const f of fs.readdirSync(servidor).filter((f) => f.endsWith('.gs')).sort()) {
    vm.runInContext(fs.readFileSync(path.join(servidor, f), 'utf8'), ctx, { filename: f });
  }
  vm.runInContext(`
    lerJson_ = function (n) { return __mem[n] === undefined ? null : JSON.parse(JSON.stringify(__mem[n])); };
    gravarJson_ = function (n, v) { __mem[n] = JSON.parse(JSON.stringify(v)); };
    atualizarJsonComTrava_ = function (n, f) { const v = f(lerJson_(n)); if (v !== undefined && v !== null) gravarJson_(n, v); return v; };
    // Sem Overpass no robô: os bairros vêm de dados/bairros (IBGE e OSM já publicados)
    const __bairrosOriginal = obterBairrosOsm_;
    obterBairrosOsm_ = function (mun) { return __bairrosOriginal(mun, true); };
    // Sem Google Maps no robô: endereço e rua ficam pendentes (o servidor geocodifica depois). Orçamento zero
    // evita gravar 'NAO_ENCONTRADO' no dicionário da cidade, o que impediria o servidor de tentar de novo.
    const __ctxOriginal = criarContextoGeo_;
    criarContextoGeo_ = function (mun, locais) { return __ctxOriginal(mun, locais, { restantes: 0 }); };
  `, Object.assign(ctx, { __mem: memoria }));
  return { ctx, memoria, estat, UrlFetchApp, falhasSeguidasGoogle: () => falhasSeguidasGoogle };
}

module.exports = { criarAmbiente, RAIZ };
