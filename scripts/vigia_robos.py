"""
Vigia dos robôs (GitHub Actions, .github/workflows/vigia_robos.yml).

Roda sozinho sempre que um robô de dados termina. Se encontrar um problema:
  1. abre um aviso (issue) no repositório com o diagnóstico; o GitHub manda o aviso por e-mail;
  2. tenta resolver sozinho, com novas tentativas espaçadas (15 min, 1 h e 2 h depois);
  3. quando a tentativa dá certo, comenta "resolvido" e fecha o aviso (outro e-mail);
  4. se nada der certo hoje, deixa o aviso aberto e explica; a próxima execução agendada que der
     certo fecha o aviso.

Problema = o robô falhou (vermelho no Actions) OU terminou bem mas anotou em dados/saude_robos.json
que uma fonte estava fora do ar nesta execução (o robô mantém os dados anteriores nesse caso).

O painel não depende do robô na hora da consulta: ele lê os arquivos já publicados. Uma falha aqui
só atrasa a atualização dos dados; os usuários continuam vendo a última versão boa.

Teste sem rede: python scripts/vigia_robos.py --teste
"""
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

REPO = os.environ.get('GITHUB_REPOSITORY', 'marciovargas-ai/mapa-seguranca-sinesp')
API = 'https://api.github.com/repos/' + REPO
TOKEN = os.environ.get('GH_TOKEN', '')
DONO = REPO.split('/')[0]
ROTULO = 'robo-vigia'
ESPERAS_MIN = [int(x) for x in os.environ.get('ESPERAS_MIN', '15,60,120').split(',')]
PRAZO_TOTAL_MIN = int(os.environ.get('PRAZO_TOTAL_MIN', '330'))
INICIO = time.time()
BRT = datetime.timezone(datetime.timedelta(hours=-3))


# ---------------------------------------------------------------- GitHub
def api(metodo, caminho, corpo=None, bruto=False):
    url = caminho if caminho.startswith('http') else API + caminho
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(url, data=dados, method=metodo, headers={
        'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'vigia-robos'})
    for tentativa in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                b = r.read()
                return b if bruto else (json.loads(b) if b else {})
        except urllib.error.HTTPError as e:
            if e.code in (500, 502, 503, 504) and tentativa < 3:
                time.sleep(10 * (tentativa + 1)); continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if tentativa < 3:
                time.sleep(10 * (tentativa + 1)); continue
            raise


def hora(iso=None):
    d = datetime.datetime.fromisoformat(iso.replace('Z', '+00:00')) if iso else datetime.datetime.now(datetime.timezone.utc)
    return d.astimezone(BRT).strftime('%d/%m/%Y às %H:%M')


def minutos_restantes():
    return PRAZO_TOTAL_MIN - (time.time() - INICIO) / 60


# ---------------------------------------------------------------- Diagnóstico
CAUSAS = [
    (re.compile(r'timed out|Connection timed out|Errno 110|Read timed out|timeout', re.I),
     'O site da fonte oficial não respondeu (tempo esgotado). Costuma ser queda ou lentidão do site do governo.'),
    (re.compile(r'Connection refused|Errno 111|Name or service not known|Temporary failure in name resolution|Errno -[23]', re.I),
     'Não foi possível conectar ao site da fonte (fora do ar ou endereço indisponível).'),
    (re.compile(r'HTTP Error 5\d\d|\b50[234]\b', re.I), 'O site da fonte respondeu com erro interno (5xx).'),
    (re.compile(r'HTTP Error 404|\b404\b', re.I), 'A fonte não encontrou o arquivo (404): pode ter mudado de endereço.'),
    (re.compile(r'HTTP Error 429|rate limit|limite de acesso', re.I), 'A fonte limitou o número de acessos (429).'),
    (re.compile(r'rejected|non-fast-forward|failed to push|could not read Username', re.I),
     'O robô não conseguiu gravar no GitHub (outro robô publicou ao mesmo tempo).'),
    (re.compile(r'dias sem atualizar|nunca atualizou', re.I), 'Uma fonte passou do limite de dias sem atualizar.'),
    (re.compile(r'Traceback|Error:|SyntaxError|TypeError|KeyError|ValueError', re.I),
     'Erro no código do robô (provável mudança no formato do arquivo da fonte).'),
]


def causa_provavel(texto):
    for re_, explicacao in CAUSAS:
        if re_.search(texto):
            return explicacao
    return 'Causa não identificada no registro; veja o link da execução.'


def linhas_de_erro(log):
    linhas = [re.sub(r'^\S+Z ', '', l).strip() for l in log.splitlines()]
    sinal = re.compile(r'##\[error\]|::error::|error|Error|Errno|Traceback|timed out|falh|indispon|nada processado', re.I)
    ruido = re.compile(r'git config|extraheader|Node\.js 20 is deprecated|^\[command\]|continue-on-error', re.I)
    achadas = [l for l in linhas if sinal.search(l) and not ruido.search(l)]
    vistas, saida = set(), []
    for l in achadas[-12:]:
        k = re.sub(r'\d+', '#', l)
        if k not in vistas:
            vistas.add(k); saida.append(l[:240])
    return saida[-8:]


def problema_da_execucao(run):
    """None se a execução foi boa; senão um dicionário com o que aconteceu."""
    conclusao = run.get('conclusion')
    if conclusao in ('cancelled', 'skipped', 'neutral', None):
        return None
    if conclusao != 'success':
        jobs = api('GET', f"/actions/runs/{run['id']}/jobs?per_page=100").get('jobs', [])
        ruins = [j for j in jobs if j.get('conclusion') not in ('success', 'skipped')]
        linhas, nomes = [], []
        for j in ruins[:4]:
            passos = [s['name'] for s in j.get('steps', []) if s.get('conclusion') == 'failure']
            nomes.append(j['name'] + (f" (etapa: {', '.join(passos)})" if passos else ''))
            try:
                log = api('GET', f"/actions/jobs/{j['id']}/logs", bruto=True).decode('utf-8', 'ignore')
                linhas += linhas_de_erro(log)
            except Exception as e:
                linhas.append(f'(registro indisponível: {e})')
        return {'tipo': 'falha', 'resumo': 'O robô falhou', 'onde': nomes, 'linhas': linhas[-10:],
                'causa': causa_provavel('\n'.join(linhas))}
    # Terminou bem: olha se alguma fonte ficou fora do ar nesta execução (o robô manteve os dados anteriores)
    try:
        import base64
        saude = json.loads(base64.b64decode(api('GET', '/contents/dados/saude_robos.json?ref=main')['content']))
    except Exception:
        return None
    inicio = run.get('run_started_at') or run.get('created_at')
    fontes = [(k, v) for k, v in saude.items() if v.get('situacao') != 'ok' and v.get('ultima_tentativa', '') >= inicio[:19]]
    if not fontes:
        return None
    linhas = [f"{k}: {v.get('detalhe') or 'fonte indisponível'} (último sucesso: {hora(v['ultimo_sucesso']) if v.get('ultimo_sucesso') else 'nunca'})" for k, v in fontes]
    return {'tipo': 'fonte', 'resumo': 'Uma fonte oficial estava fora do ar; o robô manteve os dados anteriores',
            'onde': [k for k, _ in fontes], 'linhas': linhas, 'causa': causa_provavel('\n'.join(linhas))}


# ---------------------------------------------------------------- Avisos (issues)
def marcador(workflow_path):
    return f'<!-- vigia:{workflow_path} -->'


def aviso_aberto(workflow_path):
    itens = api('GET', f'/issues?state=open&labels={ROTULO}&per_page=100')
    for i in itens:
        if marcador(workflow_path) in (i.get('body') or ''):
            return i
    return None


def garantir_rotulo():
    try:
        api('POST', '/labels', {'name': ROTULO, 'color': 'D0011B', 'description': 'Aviso automático do vigia dos robôs'})
    except urllib.error.HTTPError:
        pass  # já existe


RODAPE = '\n\n---\n_Aviso automático do vigia dos robôs (`.github/workflows/vigia_robos.yml`)._'


def texto_problema(nome, run, p):
    linhas = '\n'.join(p['linhas']) or '(sem linhas de erro no registro)'
    return (f"**{p['resumo']}**: {nome}, execução de {hora(run.get('run_started_at') or run['created_at'])}.\n\n"
            f"- **Causa provável:** {p['causa']}\n"
            f"- **Onde:** {', '.join(p['onde']) or '-'}\n"
            f"- **Execução:** {run['html_url']}\n\n"
            f"Trecho do registro:\n```\n{linhas}\n```\n")


def abrir_ou_comentar(nome, path, run, p):
    garantir_rotulo()
    atual = aviso_aberto(path)
    corpo = texto_problema(nome, run, p)
    plano = (f"**O que o vigia vai fazer:** tentar de novo sozinho daqui a "
             f"{', '.join(f'{m} min' if m < 60 else f'{m // 60} h' for m in ESPERAS_MIN)} (cada espera conta a partir da tentativa anterior). "
             'Quando der certo, este aviso é fechado com a confirmação.\n\n'
             '**Para quem usa o painel:** nada sai do ar. O painel lê os arquivos já publicados, então continua '
             'mostrando os dados da última atualização boa enquanto isso.')
    if atual:
        api('POST', f"/issues/{atual['number']}/comments", {'body': 'Nova falha.\n\n' + corpo + '\n' + plano + RODAPE})
        return atual['number']
    titulo = f"Robô com problema: {nome} ({datetime.datetime.now(BRT).strftime('%d/%m')})"
    i = api('POST', '/issues', {'title': titulo, 'labels': [ROTULO], 'assignees': [DONO],
                                'body': f'@{DONO}\n\n' + corpo + '\n' + plano + '\n\n' + marcador(path) + RODAPE})
    return i['number']


def resolver(numero, nome, run, tentativa):
    como = 'na execução agendada seguinte' if tentativa == 0 else f'na tentativa automática nº {tentativa}'
    api('POST', f'/issues/{numero}/comments', {'body':
        f"✅ **Resolvido.** {nome} terminou bem {como}, em {hora(run.get('updated_at'))}. "
        f"Os dados já foram publicados e o painel usa a versão nova.\n\nExecução: {run['html_url']}" + RODAPE})
    api('PATCH', f'/issues/{numero}', {'state': 'closed', 'state_reason': 'completed'})


# ---------------------------------------------------------------- Novas tentativas
def esperar_execucao(run_id, prazo_min):
    fim = time.time() + prazo_min * 60
    while time.time() < fim:
        time.sleep(60)
        run = api('GET', f'/actions/runs/{run_id}')
        if run.get('status') == 'completed':
            return run
    return None


def tentar_de_novo(run, workflow_path, p):
    """Falha: roda de novo só os jobs que falharam. Fonte fora do ar: dispara o robô de novo."""
    if p['tipo'] == 'falha':
        api('POST', f"/actions/runs/{run['id']}/rerun-failed-jobs")
        time.sleep(20)
        return run['id']
    antes = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
    api('POST', f"/actions/workflows/{os.path.basename(workflow_path)}/dispatches", {'ref': 'main'})
    for _ in range(20):
        time.sleep(15)
        runs = api('GET', f"/actions/workflows/{os.path.basename(workflow_path)}/runs?event=workflow_dispatch&per_page=5").get('workflow_runs', [])
        novos = [r for r in runs if r['created_at'] >= antes[:19]]
        if novos:
            return novos[0]['id']
    return None


def main():
    if '--teste' in sys.argv:
        return teste()
    ev = json.load(open(os.environ['GITHUB_EVENT_PATH'], encoding='utf-8'))
    run = ev.get('workflow_run') or {}
    if not run:
        print('Sem execução para vigiar.'); return 0
    nome, path = run['name'], run['path']
    if run.get('head_branch') != 'main':
        print('Execução fora do main; ignorada.'); return 0
    # Execuções disparadas pelo próprio vigia (tentativas) são acompanhadas por ele mesmo
    if (run.get('triggering_actor') or {}).get('login') == 'github-actions[bot]' and (run.get('run_attempt', 1) > 1 or run.get('event') == 'workflow_dispatch'):
        print('Tentativa disparada pelo vigia; quem acompanha é a execução do vigia que a disparou.'); return 0

    p = problema_da_execucao(run)
    if not p:
        aberto = aviso_aberto(path)
        if aberto:
            resolver(aberto['number'], nome, run, 0)
            print(f"Aviso #{aberto['number']} fechado: {nome} voltou a funcionar.")
        else:
            print(f'{nome}: tudo certo.')
        return 0

    numero = abrir_ou_comentar(nome, path, run, p)
    print(f"Aviso #{numero} aberto/atualizado: {p['resumo']} ({p['causa']})")
    atual = run
    for n, espera in enumerate(ESPERAS_MIN, 1):
        if minutos_restantes() < espera + 30:
            break
        print(f'Tentativa {n}: esperando {espera} min…', flush=True)
        time.sleep(espera * 60)
        novo_id = tentar_de_novo(atual, path, p)
        if not novo_id:
            api('POST', f'/issues/{numero}/comments', {'body': f'Tentativa nº {n}: não consegui disparar o robô de novo.' + RODAPE})
            continue
        fim = esperar_execucao(novo_id, max(10, minutos_restantes() - 5))
        if not fim:
            api('POST', f'/issues/{numero}/comments', {'body': f'Tentativa nº {n} ainda em andamento no fim do prazo do vigia. Se terminar bem, a próxima execução fecha este aviso.' + RODAPE})
            return 0
        p2 = problema_da_execucao(fim)
        if not p2:
            resolver(numero, nome, fim, n)
            print(f'Resolvido na tentativa {n}.')
            return 0
        atual, p = fim, p2
        api('POST', f'/issues/{numero}/comments', {'body': f"Tentativa nº {n} ({hora()}) ainda não resolveu: {p2['causa']}\n\n```\n" +
                                                     '\n'.join(p2['linhas'][-5:]) + '\n```' + RODAPE})
    api('POST', f'/issues/{numero}/comments', {'body':
        '⚠️ **Não resolveu sozinho hoje.** O painel continua com os dados da última atualização boa. '
        'O aviso fica aberto e é fechado automaticamente quando a próxima execução agendada der certo. '
        'Se a causa for erro no código do robô (e não queda do site), é preciso ajuste manual.' + RODAPE})
    return 0


def teste():
    log = """2026-12-16T06:31:00Z municípios na base: 700
2026-12-16T06:31:01Z   nova tentativa https://www.ssp.sp.gov.br/x.xlsx <urlopen error [Errno 110] Connection timed out>
2026-12-16T06:31:02Z   nova tentativa https://www.ssp.sp.gov.br/x.xlsx <urlopen error [Errno 110] Connection timed out>
2026-12-16T06:51:00Z sem arquivo 2025 <urlopen error [Errno 110] Connection timed out>
2026-12-16T06:51:00Z nada processado
2026-12-16T06:51:01Z ##[error]Process completed with exit code 1.
2026-12-16T06:51:02Z [command]/usr/bin/git config --local --unset-all http.https://github.com/.extraheader"""
    l = linhas_de_erro(log)
    print('\n'.join(l)); print('Causa:', causa_provavel('\n'.join(l)))
    assert 'tempo esgotado' in causa_provavel('\n'.join(l))
    assert not any('extraheader' in x for x in l)
    assert 'gravar no GitHub' in causa_provavel('! [rejected] main -> main (fetch first)')
    print('ok')
    return 0


if __name__ == '__main__':
    sys.exit(main())
