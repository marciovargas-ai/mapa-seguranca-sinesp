"""
Gera os arquivos HTML do Apps Script a partir do build do painel Angular.

  cd painel && npx ng build && cd .. && python3 scripts/gerar_apps_script.py [pasta_saida] [--sha COMMIT]

Com --sha, o Painel.html carrega o aplicativo pela CDN do jsDelivr a partir do
commit indicado (publicado/painel.js): o navegador guarda o arquivo e as
aberturas seguintes não baixam o aplicativo de novo. Se a CDN falhar, o painel
pede as partes ao Apps Script (função obterParteApp). Sem --sha, o aplicativo
vai embutido na página, como antes.

Fluxo de publicação: gerar, commitar publicado/painel.js, gerar de novo com
--sha <commit> e copiar os HTML para o editor do Apps Script.

Saída (cada arquivo vira um arquivo HTML no editor do Apps Script):
  Painel.html          modelo da página (fontes, Leaflet, Chart.js e os includes)
  Painel_Estilos.html  CSS global (tema Material)
  Painel_App_N.html    o aplicativo, dividido em partes de até ~180 KB. O Apps Script
                       só aceita HTML válido em cada arquivo, então cada parte é um
                       <script> que guarda um pedaço do código como texto; a última
                       linha do modelo junta os pedaços e executa o aplicativo
"""
import json
import os
import sys

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(RAIZ, 'painel', 'dist', 'painel', 'browser')
TAMANHO_PARTE = 180_000

MODELO = """<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>Mapa da Segurança</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <!-- Conexões abertas cedo: bibliotecas, aplicativo, dados do robô (CDN) e IBGE -->
  <link rel="preconnect" href="https://cdnjs.cloudflare.com">
  <link rel="preconnect" href="https://cdn.jsdelivr.net">
  <link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
  <link rel="preconnect" href="https://servicodados.ibge.gov.br" crossorigin>
  {PRELOAD}<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
  <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,400,0..1,0" rel="stylesheet">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet.markercluster/1.5.3/MarkerCluster.min.css">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet.markercluster/1.5.3/MarkerCluster.Default.min.css">
  <script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet.markercluster/1.5.3/leaflet.markercluster.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet.heat/0.2.0/leaflet-heat.js"></script>
  <!-- Gráficos não bloqueiam a primeira pintura: o painel desenha quando a biblioteca chega -->
  <script defer src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <?!= incluir('Painel_Estilos'); ?>
</head>
<body>
  <app-root></app-root>
  <script>var BASE_MUNICIPIOS_BR = <?!= obterBaseMunicipiosJson() ?>;</script>
  <!-- Aplicativo Angular (gerado por scripts/gerar_apps_script.py; não editar à mão) -->
  <script>window.__PAINEL_APP = [];</script>
  {INCLUDES}
  <script>(new Function(window.__PAINEL_APP.join('')))(); delete window.__PAINEL_APP;</script>
</body>
</html>
"""

CARREGADOR_CDN = """<!-- Aplicativo Angular pela CDN (gerado por scripts/gerar_apps_script.py; não editar à mão) -->
  <script>
  (function () {
    // Mesmo arquivo em três endereços da CDN; só se nenhum responder o navegador pede as partes ao Apps Script
    // A versão vem do servidor (versaoPainel_ lê publicado/versao.txt no GitHub): o painel se atualiza sem recopiar este arquivo
    var CAMINHO = '/gh/marciovargas-ai/mapa-seguranca-sinesp@<?!= versaoPainel_(\'{SHA}\') ?>/publicado/painel.js';
    var ENDERECOS = ['https://cdn.jsdelivr.net', 'https://fastly.jsdelivr.net', 'https://gcore.jsdelivr.net'];
    var PARTES = {N};
    var feito = false;
    function reserva() {
      if (feito || window.__PAINEL_INICIADO) return; feito = true;
      var partes = [], recebidas = 0;
      var run = (window.google && google.script && google.script.run) || window.__servidorTeste;
      for (var i = 1; i <= PARTES; i++) (function (i) {
        run.withSuccessHandler(function (t) {
          partes[i - 1] = t;
          if (++recebidas === PARTES && !window.__PAINEL_INICIADO) (new Function(partes.join('')))();
        }).obterParteApp(i);
      })(i);
    }
    function tentar(n) {
      if (n >= ENDERECOS.length) return reserva();
      var s = document.createElement('script');
      s.src = ENDERECOS[n] + CAMINHO;
      s.onload = function () { feito = true; };
      s.onerror = function () { if (!feito) tentar(n + 1); };
      document.body.appendChild(s);
    }
    tentar(0);
    // CDN lenta (primeiro acesso a uma versão nova): espera mais antes de usar a reserva
    setTimeout(function () { if (!feito && !window.__PAINEL_INICIADO) reserva(); }, 25000);
  })();
  </script>"""


def main():
    args = [a for i, a in enumerate(sys.argv[1:], 1) if a != '--sha' and sys.argv[i - 1] != '--sha']
    saida = args[0] if args else os.path.join(RAIZ, 'apps-script')
    os.makedirs(saida, exist_ok=True)
    with open(os.path.join(DIST, 'main.js'), encoding='utf-8') as f:
        js = f.read()
    with open(os.path.join(DIST, 'styles.css'), encoding='utf-8') as f:
        css = f.read()

    # O CSS global vai junto com o aplicativo: assim o tema sempre combina com o código, mesmo que o
    # Painel_Estilos do Apps Script esteja de uma versão antiga (ele fica só como reserva até o app abrir)
    css_js = json.dumps(css, ensure_ascii=False).replace('<', '\\u003c')
    js = ("(function(){try{var h=document.head;h.querySelectorAll('style').forEach(function(s){"
          "if(s.id!=='painel-estilos'&&s.textContent.indexOf('--mat-sys')>=0)s.remove();});"
          "var e=document.getElementById('painel-estilos')||document.createElement('style');e.id='painel-estilos';"
          "e.textContent=" + css_js + ";h.appendChild(e);}catch(x){}})();\n") + js

    # Partes cortadas em ';' ou '}' para cada arquivo terminar num ponto legível
    partes, inicio = [], 0
    while inicio < len(js):
        fim = min(len(js), inicio + TAMANHO_PARTE)
        if fim < len(js):
            corte = max(js.rfind(';', inicio, fim), js.rfind('}', inicio, fim))
            if corte > inicio + TAMANHO_PARTE // 2:
                fim = corte + 1
        partes.append(js[inicio:fim])
        inicio = fim

    for nome in os.listdir(saida):
        if nome.startswith('Painel_App_') and nome.endswith('.html'):
            os.remove(os.path.join(saida, nome))
    for i, parte in enumerate(partes, 1):
        with open(os.path.join(saida, f'Painel_App_{i}.html'), 'w', encoding='utf-8') as f:
            # Texto JSON com "<" escrito como \\u003c: nada dentro dele fecha ou confunde o <script>
            texto = json.dumps(parte, ensure_ascii=False).replace('<', '\\u003c')
            f.write(f'<script>window.__PAINEL_APP.push({texto});</script>\n')
    with open(os.path.join(saida, 'Painel_Estilos.html'), 'w', encoding='utf-8') as f:
        f.write('<style>\n' + css + '\n</style>\n')
    os.makedirs(os.path.join(RAIZ, 'publicado'), exist_ok=True)
    with open(os.path.join(RAIZ, 'publicado', 'painel.js'), 'w', encoding='utf-8') as f:
        f.write(js)

    sha = sys.argv[sys.argv.index('--sha') + 1] if '--sha' in sys.argv else ''
    if sha:
        pagina = MODELO.replace("""  <script>window.__PAINEL_APP = [];</script>
  {INCLUDES}
  <script>(new Function(window.__PAINEL_APP.join('')))(); delete window.__PAINEL_APP;</script>
""", '  ' + CARREGADOR_CDN.replace('{SHA}', sha).replace('{N}', str(len(partes))) + '\n')
        pagina = pagina.replace('  <!-- Aplicativo Angular (gerado por scripts/gerar_apps_script.py; não editar à mão) -->\n', '')
        # O navegador começa a baixar o aplicativo junto com o <head>, sem esperar o fim da página
        pagina = pagina.replace('{PRELOAD}', '<link rel="preload" as="script" href="https://cdn.jsdelivr.net/gh/marciovargas-ai/mapa-seguranca-sinesp@<?!= versaoPainel_(\'' + sha + '\') ?>/publicado/painel.js">\n  ')
    else:
        includes = '\n  '.join(f"<?!= incluir('Painel_App_{i}'); ?>" for i in range(1, len(partes) + 1))
        pagina = MODELO.replace('{INCLUDES}', includes).replace('{PRELOAD}', '')
    with open(os.path.join(saida, 'Painel.html'), 'w', encoding='utf-8') as f:
        f.write(pagina)
    if sha:
        # Versão que o servidor entrega a todos (versaoPainel_ em 3_Ingestao_SSP_Matriz.gs)
        with open(os.path.join(RAIZ, 'publicado', 'versao.txt'), 'w', encoding='utf-8') as f:
            f.write(sha + '\n')
    print(f'{len(partes)} partes do aplicativo em {saida}')


if __name__ == '__main__':
    main()
