/**
 * 18_Servicos_Publicos.gs
 * Relatório em PDF dos serviços públicos mais próximos de unidades Shopee, endereços, CEPs ou pinos:
 * Polícia Militar, Polícia Civil, Guarda Municipal, Corpo de Bombeiros e saúde (hospital, UPA/pronto-socorro, UBS).
 *
 * O painel já calcula tudo (base do robô scripts/servicos_publicos.py: CNES + OpenStreetMap; distância pelo
 * caminho pelo OSRM) e manda pronto. Aqui só monta o PDF, com um mapa estático por ponto (serviço Maps do
 * Apps Script), e salva na pasta "Mapa da Segurança - Exportações" do Drive (a mesma do assistente de IA).
 */

const LIMITE_PONTOS_RELATORIO_ = 40;

const TEXTOS_SERVICOS_ = {
  pt: {
    titulo: 'Serviços públicos mais próximos', local: 'Recorte', gerado: 'gerado em', ponto: 'Ponto de referência',
    tipo: 'Tipo', nome: 'Nome', reta: 'Linha reta', caminho: 'Pelo caminho', tempo: 'Carro', tel: 'Telefone', end: 'Endereço',
    h24: '24 horas', sem: 'Sem registro a menos de {0} km', emerg: 'Telefones de emergência',
    numeros: '190 Polícia Militar · 197 Polícia Civil · 153 Guarda Municipal · 193 Corpo de Bombeiros · 192 SAMU',
    legenda: 'No mapa: S = ponto de referência; P = PM, D = Polícia Civil, G = Guarda Municipal, B = Bombeiros, H = hospital, U = UPA/pronto-socorro, S verde = UBS, O = outra polícia.',
    nota: 'Distância em linha reta e pelo caminho (OSRM, OpenStreetMap, sem trânsito). Confirme endereço e horário antes de uma emergência.',
    resumo: 'Resumo', unidades: 'pontos', min: 'min',
  },
  en: {
    titulo: 'Nearest public services', local: 'Area', gerado: 'generated on', ponto: 'Reference point',
    tipo: 'Type', nome: 'Name', reta: 'Straight line', caminho: 'By road', tempo: 'Car', tel: 'Phone', end: 'Address',
    h24: '24 hours', sem: 'None within {0} km', emerg: 'Emergency numbers',
    numeros: '190 Military Police · 197 Civil Police · 153 Municipal Guard · 193 Fire Department · 192 SAMU (ambulance)',
    legenda: 'On the map: S = reference point; P = Military Police, D = Civil Police, G = Municipal Guard, B = Fire Dept., H = hospital, U = urgent care, green S = primary care, O = other police.',
    nota: 'Straight-line and road distance (OSRM, OpenStreetMap, no traffic). Confirm address and hours before an emergency.',
    resumo: 'Summary', unidades: 'points', min: 'min',
  },
};

const NOMES_CAT_EN_ = {
  PM: 'Military Police', PC: 'Civil Police (station)', GM: 'Municipal Guard', BOMBEIROS: 'Fire Department',
  HOSPITAL: 'Hospital', PRONTO: 'Urgent care / ER', UBS: 'Primary care clinic', OUTRA_POLICIA: 'Other police',
};

/**
 * Chamado pelo painel (google.script.run.gerarRelatorioServicos).
 * dados = { titulo, escopo, fontes, raioMax, pontos: [{ titulo, sub, lat, lng, faltando[], servicos: [{ cat, catNome, cor, letra,
 *           nome, sub, tel, end, h24, lat, lng, km, kmRota, minRota }] }] }
 */
function gerarRelatorioServicos(dados, idioma) {
  try {
    const t = TEXTOS_SERVICOS_[idioma === 'en' ? 'en' : 'pt'];
    const pontos = (dados && dados.pontos || []).slice(0, LIMITE_PONTOS_RELATORIO_);
    if (!pontos.length) return { ok: false, erro: 'nenhum ponto para o relatório' };
    const html = htmlRelatorioServicos_(dados, pontos, t, idioma === 'en');
    const nome = ('Mapa da Segurança - ' + t.titulo + ' - ' + String(dados.titulo || '')).slice(0, 120) + ' - ' +
      Utilities.formatDate(new Date(), CONFIG.FUSO, 'dd-MM-yyyy HH.mm');
    const pdf = Utilities.newBlob(html, 'text/html', 'servicos.html').getAs('application/pdf').setName(nome + '.pdf');
    const arquivo = obterPastaExportacoes_().createFile(pdf);
    try { arquivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* domínio pode bloquear */ }
    return { ok: true, url: arquivo.getUrl(), nome: arquivo.getName() };
  } catch (e) {
    return { ok: false, erro: String(e && e.message || e) };
  }
}

function htmlRelatorioServicos_(dados, pontos, t, en) {
  const fmtKm = function (v) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    if (n < 1) return Math.round(n * 1000) + ' m';
    return (en ? (Math.round(n * 10) / 10).toFixed(1) : String(Math.round(n * 10) / 10).replace('.', ',')) + ' km';
  };
  const raio = Number(dados.raioMax) || 60;
  let corpo = '';
  pontos.forEach(function (p, i) {
    const mapa = mapaEstaticoServicos_(p);
    const linhas = (p.servicos || []).map(function (s) {
      const cat = en ? (NOMES_CAT_EN_[s.cat] || s.catNome) : s.catNome;
      return '<tr><td><span class="dot" style="background:' + escHtml_(s.cor || '#555') + '">' + escHtml_(s.letra || '') + '</span>' + escHtml_(cat) + '</td>' +
        '<td><b>' + escHtml_(s.nome) + '</b><br><span class="mini">' + escHtml_(s.sub || '') + (s.h24 ? ' · ' + t.h24 : '') + '</span></td>' +
        '<td class="num">' + fmtKm(s.km) + '</td><td class="num">' + fmtKm(s.kmRota) + '</td>' +
        '<td class="num">' + (s.minRota ? s.minRota + ' ' + t.min : '—') + '</td>' +
        '<td>' + escHtml_(s.tel || '—') + '</td><td class="mini">' + escHtml_(s.end || '—') + '</td></tr>';
    }).join('');
    const faltando = (p.faltando || []).length
      ? '<p class="mini">' + escHtml_(t.sem.replace('{0}', raio)) + ': ' + escHtml_(p.faltando.join(', ')) + '</p>' : '';
    corpo += '<div class="ponto' + (i ? ' quebra' : '') + '">' +
      '<h2>' + escHtml_(p.titulo) + '</h2><div class="meta">' + escHtml_(p.sub || '') +
      ' · ' + Number(p.lat).toFixed(5) + ', ' + Number(p.lng).toFixed(5) + '</div>' +
      (mapa ? '<img class="mapa" src="' + mapa + '">' : '') +
      '<table><tr><th>' + t.tipo + '</th><th>' + t.nome + '</th><th>' + t.reta + '</th><th>' + t.caminho + '</th><th>' + t.tempo + '</th><th>' + t.tel + '</th><th>' + t.end + '</th></tr>' +
      linhas + '</table>' + faltando + '</div>';
  });
  return '<html><head><meta charset="utf-8"><style>' +
    'body{font-family:Arial,sans-serif;color:#1f2937;font-size:10pt;margin:24px}' +
    '.topo{border-bottom:3px solid #EE4D2D;padding-bottom:8px;margin-bottom:12px}' +
    '.marca{color:#EE4D2D;font-weight:bold;font-size:16pt}.sub{color:#113366;font-size:12pt;margin-top:4px}' +
    '.meta{color:#6b7280;font-size:9pt;margin-bottom:6px}h2{color:#113366;font-size:13pt;margin:14px 0 2px}' +
    '.quebra{page-break-before:always}.mapa{width:100%;max-width:680px;border:1px solid #d1d5db;margin:6px 0}' +
    'table{border-collapse:collapse;width:100%;margin:6px 0}th{background:#113366;color:#fff;text-align:left;font-size:9pt}' +
    'th,td{border:1px solid #d1d5db;padding:4px 6px;font-size:9pt;vertical-align:top}.num{text-align:right;white-space:nowrap}' +
    '.mini{color:#6b7280;font-size:8pt}.dot{display:inline-block;width:14px;height:14px;line-height:14px;border-radius:7px;color:#fff;' +
    'text-align:center;font-size:7pt;font-weight:bold;margin-right:5px}' +
    '.emerg{background:#FDE7E2;color:#7a2410;border-radius:8px;padding:8px 10px;margin:12px 0;font-size:9.5pt}' +
    '.rodape{margin-top:14px;color:#6b7280;font-size:8pt;border-top:1px solid #e5e7eb;padding-top:6px}' +
    '</style></head><body>' +
    '<div class="topo"><div class="marca">Mapa da Segurança</div><div class="sub">' + escHtml_(t.titulo) + ' · ' + escHtml_(dados.titulo || '') + '</div>' +
    '<div class="meta">' + t.local + ': ' + escHtml_(dados.escopo || '') + ' · ' + pontos.length + ' ' + t.unidades + ' · ' + t.gerado + ' ' +
    Utilities.formatDate(new Date(), CONFIG.FUSO, 'dd/MM/yyyy HH:mm') + '</div></div>' +
    '<div class="emerg"><b>' + t.emerg + ':</b> ' + t.numeros + '</div>' +
    corpo +
    '<div class="rodape">' + escHtml_(t.legenda) + '<br>' + escHtml_(t.nota) + '<br>' + escHtml_(dados.fontes || '') + '</div>' +
    '</body></html>';
}

/** Mapa estático do ponto com os serviços (data URI). Sem cota ou com erro, o relatório sai sem mapa. */
function mapaEstaticoServicos_(p) {
  try {
    const m = Maps.newStaticMap().setSize(640, 340).setLanguage('pt-BR').setMapType(Maps.StaticMap.Type.ROADMAP);
    m.setMarkerStyle(Maps.StaticMap.MarkerSize.MID, '0xEE4D2D', 'S').addMarker(Number(p.lat), Number(p.lng));
    (p.servicos || []).slice(0, 24).forEach(function (s) {
      const cor = '0x' + String(s.cor || '#555555').replace('#', '');
      m.setMarkerStyle(Maps.StaticMap.MarkerSize.SMALL, cor, String(s.letra || '').slice(0, 1)).addMarker(Number(s.lat), Number(s.lng));
    });
    const blob = m.getBlob();
    return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (e) {
    return '';
  }
}
