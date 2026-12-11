/**
 * Robô de notícias (GitHub Actions): roda a MESMA coleta do servidor (servidor/*.gs) para todos os
 * municípios de um estado e grava um arquivo por cidade. O servidor do Apps Script importa esse arquivo
 * na primeira consulta da cidade (importarNoticiasGithub_), e a cidade abre em segundos.
 *
 * Uso: node robo/coletar_noticias.js <UF> <pasta de saída>
 *   A pasta já pode ter os arquivos da rodada anterior (<ibge>.json): a coleta continua deles
 *   (só busca o que é novo) e respeita o prazo de atualização de cada cidade.
 * Variáveis: MINUTOS (tempo máximo da rodada, padrão 290), LIMITE (máx. de cidades, para teste).
 *
 * Diferenças para o Apps Script: sem geocodificação do Google (rua/endereço ficam pendentes e o servidor
 * resolve depois), sem Overpass (bairros vêm dos arquivos do IBGE/OSM já publicados em dados/bairros)
 * e sem Drive (memória + arquivos da pasta de saída).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RAIZ = path.join(__dirname, '..');
const UF = String(process.argv[2] || '').toUpperCase();
const SAIDA = process.argv[3] || path.join(RAIZ, 'saida', UF);
const MINUTOS = Number(process.env.MINUTOS || 290);
const LIMITE = Number(process.env.LIMITE || 0);
if (!UF) { console.error('Informe a UF'); process.exit(1); }
fs.mkdirSync(SAIDA, { recursive: true });

const { criarAmbiente } = require('./ambiente');
const { ctx, memoria, estat, UrlFetchApp, falhasSeguidasGoogle: falhasGoogle } = criarAmbiente();

// ---------- Diagnóstico (DIAGNOSTICO=1): conta onde as notícias ficam pelo caminho ----------
const diag = { itensGoogle: 0, porBusca: [], foraDaCidade: 0, naoCrime: 0, aceitas: 0, amostraFora: [], amostraNaoCrime: [] };
if (process.env.DIAGNOSTICO) {
  ctx.__diag = diag;
  vm.runInContext(`
    const __cid = noticiaDaCidade_;
    noticiaDaCidade_ = function (mun, texto) { const ok = __cid.apply(this, arguments); if (!ok) { __diag.foraDaCidade++; if (__diag.amostraFora.length < 80) __diag.amostraFora.push(String(texto).slice(0, 160)); } return ok; };
    const __cls = classificarCrimeNLP_;
    classificarCrimeNLP_ = function (texto) { const r = __cls.apply(this, arguments); if (!r.valido) { __diag.naoCrime++; if (__diag.amostraNaoCrime.length < 80) __diag.amostraNaoCrime.push(String(texto).slice(0, 160)); } else __diag.aceitas++; return r; };
  `, ctx);
  const buscarOriginal = UrlFetchApp.fetchAll;
  UrlFetchApp.fetchAll = (lista) => {
    const r = buscarOriginal(lista);
    lista.forEach((p, i) => {
      const u = typeof p === 'string' ? p : p.url;
      if (!/news\.google\.com\/rss/.test(u)) return;
      const n = (r[i].getContentText().match(/<item>/g) || []).length;
      diag.itensGoogle += n;
      diag.porBusca.push([decodeURIComponent((u.match(/q=([^&]+)/) || [])[1] || '').slice(0, 140), r[i].getResponseCode(), n]);
    });
    return r;
  };
}

// ---------- Fila do estado ----------
const pop = (() => {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(RAIZ, 'dados', 'populacao.json'), 'utf8'));
    const m = {};
    Object.values(p.ufs[UF] || {}).forEach((x) => { if (x && x[0]) m[String(x[0])] = Number(x[1]) || 0; });
    return m;
  } catch (e) { return {}; }
})();
/** Cidade grande muda todo dia; cidade pequena tem pouca notícia nova. */
function prazoDias(hab) { return hab >= 100000 ? 1 : hab >= 20000 ? 2 : 4; }

const arqIndice = path.join(SAIDA, 'indice.json');
let indice = { uf: UF, cidades: {} };
try { indice = JSON.parse(fs.readFileSync(arqIndice, 'utf8')); indice.cidades = indice.cidades || {}; } catch (e) { /* primeira rodada */ }

const VERSAO_FILTRO = vm.runInContext('VERSAO_FILTRO_CIDADE_', ctx);
const municipios = vm.runInContext(`listarMunicipiosUF_(${JSON.stringify(UF)})`, ctx);
const agora = Date.now();
const fila = municipios
  .map((m) => {
    const ant = indice.cidades[m.ibge];
    const hab = pop[m.ibge] || 0;
    const idadeDias = ant ? (agora - ant[0]) / 86400000 : Infinity;
    // Filtro novo no servidor (VERSAO_FILTRO_CIDADE_): a cidade é refeita mesmo dentro do prazo
    const filtroVelho = ant && (ant[2] || 0) < VERSAO_FILTRO;
    return { m, hab, idadeDias, vencida: filtroVelho || idadeDias >= prazoDias(hab) - 0.1 };
  })
  // IBGES=código,código: força só essas cidades (diagnóstico ou atualização avulsa)
  .filter((x) => (process.env.IBGES ? process.env.IBGES.split(',').includes(String(x.m.ibge)) : x.vencida))
  // Nunca coletadas primeiro (das maiores para as menores); depois as mais atrasadas
  .sort((a, b) => (a.idadeDias === Infinity) !== (b.idadeDias === Infinity) ? (a.idadeDias === Infinity ? -1 : 1)
    : a.idadeDias === Infinity ? b.hab - a.hab : b.idadeDias / prazoDias(b.hab) - a.idadeDias / prazoDias(a.hab));
console.log(`${UF}: ${municipios.length} municípios, ${fila.length} na fila desta rodada (limite ${MINUTOS} min)`);

const inicio = Date.now();
let feitas = 0, erros = 0, paradaGoogle = false;
for (const item of fila) {
  if (LIMITE && feitas >= LIMITE) break;
  if (Date.now() - inicio > MINUTOS * 60000) { console.log('Tempo da rodada esgotado; o resto fica para a próxima.'); break; }
  if (falhasGoogle() >= 40) { paradaGoogle = true; console.log('O Google Notícias parou de responder (limite de acesso). Rodada encerrada.'); break; }
  const mun = item.m;
  const nomeArq = 'cidade_' + mun.ibge + '.json';
  const arqCidade = path.join(SAIDA, mun.ibge + '.json');
  try { if (fs.existsSync(arqCidade)) memoria[nomeArq] = JSON.parse(fs.readFileSync(arqCidade, 'utf8')); } catch (e) { /* recomeça */ }
  const t0 = Date.now();
  if (process.env.LOG_CIDADES) console.log('  → ' + mun.nome);
  const antesGoogle = estat.google, antesFalhas = estat.googleFalhas;
  try {
    const r = vm.runInContext(`coletarNoticiasCidade_(${JSON.stringify(mun)})`, ctx);
    const reg = memoria[nomeArq];
    const falhasCidade = estat.googleFalhas - antesFalhas, buscasCidade = estat.google - antesGoogle;
    // Busca que falhou quase toda não substitui a anterior (nem marca a cidade como atualizada)
    if (r.erro || !reg || (buscasCidade && falhasCidade / buscasCidade > 0.5)) {
      erros++;
      console.log(`  ✗ ${mun.nome}: ${r.erro || 'buscas falharam'} (${falhasCidade}/${buscasCidade} falhas no Google)`);
    } else {
      reg.robo = { em: Date.now(), segundos: Math.round((Date.now() - t0) / 1000) };
      fs.writeFileSync(arqCidade, JSON.stringify(reg));
      indice.cidades[mun.ibge] = [reg.coletadoEm, (reg.ocorrencias || []).length, reg.versaoFiltro || 0];
      feitas++;
      if (feitas % 10 === 0 || process.env.LOG_CIDADES) {
        fs.writeFileSync(arqIndice, JSON.stringify(Object.assign(indice, { atualizado: Date.now() })));
      }
      console.log(`  ✓ ${mun.nome} (${item.hab || '?'} hab.): ${(reg.ocorrencias || []).length} notícias, +${r.novasOcorrencias} novas, ${Math.round((Date.now() - t0) / 1000)} s`);
    }
  } catch (e) {
    erros++;
    console.log(`  ✗ ${mun.nome}: ${String(e && e.message || e).slice(0, 200)}`);
  }
  // Libera a memória: só o estado (feeds do estado) fica entre uma cidade e outra
  Object.keys(memoria).forEach((k) => { if (!/^feeds_/.test(k)) delete memoria[k]; });
}
indice.atualizado = Date.now();
indice.rodada = { feitas, erros, paradaGoogle, minutos: Math.round((Date.now() - inicio) / 60000), pedidos: estat.pedidos, google: estat.google, googleFalhas: estat.googleFalhas };
fs.writeFileSync(arqIndice, JSON.stringify(indice));
if (process.env.DIAGNOSTICO) {
  fs.writeFileSync(path.join(SAIDA, 'diagnostico.json'), JSON.stringify(diag, null, 1));
  diag.porBusca.forEach((b) => console.log('BUSCA', b[1], b[2], b[0]));
  diag.amostraFora.forEach((t) => console.log('FORA', t));
  diag.amostraNaoCrime.forEach((t) => console.log('NAOCRIME', t));
  console.log('Diagnóstico:', JSON.stringify({ itensGoogle: diag.itensGoogle, buscas: diag.porBusca.length, foraDaCidade: diag.foraDaCidade, naoCrime: diag.naoCrime, aceitas: diag.aceitas }));
}
console.log(`${UF}: ${feitas} cidades atualizadas, ${erros} com erro, ${Object.keys(indice.cidades).length}/${municipios.length} com arquivo. ` +
  `Pedidos: ${estat.pedidos} (Google Notícias ${estat.google}, ${estat.googleFalhas} falhas).`);
console.log('Por site:', JSON.stringify(Object.entries(estat.porHost).sort((a, b) => b[1] - a[1]).slice(0, 12)));
