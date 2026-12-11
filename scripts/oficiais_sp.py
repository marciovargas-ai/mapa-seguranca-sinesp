"""
Dados oficiais por bairro e por ponto: SSP-SP (boletins de ocorrência, todos os 645 municípios).
Fonte: https://www.ssp.sp.gov.br/assets/estatistica/transparencia/spDados/SPDadosCriminais_<ANO>.xlsx
Saída por município: dados/oficial/<ibge7>.json
  { fonte, orgao, periodo, atualizado, cats:{cat:n}, bairros:{nome:{cat:n}}, pontos:[[lat,lng,cat,yyyymmdd,rubrica]],
    grade:{cat:[[lat,lng,n]]} }   pontos = crimes contra a vida (todos); grade = roubos/furtos/veículos em células de ~330 m
e dados/oficial/indice.json { ibge: {uf, orgao, periodo, total} }
"""
import datetime, json, os, re, sys, unicodedata
from rede import FonteIndisponivel, NaoPublicado, aviso, baixar, registrar_saude
from collections import Counter, defaultdict

BASE = 'https://www.ssp.sp.gov.br/assets/estatistica/transparencia/spDados/SPDadosCriminais_{}.xlsx'
SAIDA = 'dados/oficial'
CACHE = '.cache/ssp_sp'  # guardado entre execuções pelo actions/cache
ROBO = 'oficiais_sp'
CELULA = 0.003  # graus (~330 m)

CATS = [  # ordem importa
    ('tentativa', re.compile(r'(homic[ií]d|feminic).*tent|tent.*(homic[ií]d|feminic)', re.I)),
    ('cvli', re.compile(r'homic[ií]dio (simples|qualificado|doloso)|feminic|latroc|roubo seguido de morte|les[aã]o corporal seguida de morte', re.I)),
    ('estupro', re.compile(r'estupro', re.I)),
    # Só roubo de veículo (com violência); furto de veículo entra em 'furto'
    ('veiculo', re.compile(r'roubo.{0,20}ve[ií]culo|ve[ií]culo.{0,20}roubo', re.I)),
    ('carga', re.compile(r'roubo.{0,10}carga', re.I)),
    ('roubo', re.compile(r'\broubo', re.I)),
    ('furto', re.compile(r'\bfurto', re.I)),
    ('trafico', re.compile(r'tr[aá]fico (de )?drogas|associa[cç][aã]o para o tr[aá]fico', re.I)),
]
GRADE = {'roubo', 'furto', 'veiculo', 'carga'}

def categoria(*textos):
    t = ' '.join(str(x or '') for x in textos)
    if re.search(r'culposo|culposa', t, re.I): return None
    for c, rx in CATS:
        if rx.search(t): return c
    return None

def num(v):
    if v in (None, '', 'NULL'): return None
    try:
        x = float(str(v).replace(',', '.'))
        return x if x != 0 else None
    except ValueError:
        return None

def data(v):
    if isinstance(v, datetime.datetime): return v.date()
    if isinstance(v, datetime.date): return v
    s = str(v or '').strip()
    if isinstance(v, (int, float)) and 20000 < v < 80000:  # número de série do Excel
        return datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))
    s = s.split(' ')[0].split('T')[0]
    for f in ('%Y-%m-%d', '%d/%m/%Y', '%d/%m/%y', '%d-%m-%Y', '%Y/%m/%d'):
        try: return datetime.datetime.strptime(s, f).date()
        except ValueError: pass
    return None

def titulo(s):
    s = re.sub(r'\s+', ' ', str(s or '')).strip()
    return s.title() if s and s.upper() not in ('NULL', 'NAO INFORMADO', 'NÃO INFORMADO') else ''

def norm(t):
    s = unicodedata.normalize('NFD', str(t or '').lower())
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9\s]', ' ', s)).strip()

def codigos_sp():
    """Nome do município → código IBGE (7 dígitos), da base oficial do servidor."""
    txt = open('servidor/6_Base_Municipios.gs', encoding='utf-8').read()
    m = re.search(r"'SP': '((?:[^'\\]|\\.)*)'", txt)
    out = {}
    for it in (m.group(1).split(';') if m else []):
        p = it.split('|')
        if len(p) >= 2: out[norm(p[0].replace("\\'", "'"))] = '35' + p[1]
    # grafias abreviadas usadas nos boletins (S.PAULO, S.BERNARDO DO CAMPO...)
    for k in list(out):
        if k.startswith('sao '): out.setdefault('s ' + k[4:], out[k])
        if k.startswith('santo '): out.setdefault('sto ' + k[6:], out[k])
        if k.startswith('santa '): out.setdefault('sta ' + k[6:], out[k])
    return out

def main():
    import openpyxl
    hoje = datetime.date.today()
    inicio = hoje - datetime.timedelta(days=372)
    mun = defaultdict(lambda: {'cats': Counter(), 'bairros': defaultdict(Counter), 'pontos': [], 'grade': defaultdict(Counter)})
    vistos, rubricas, minimo, maximo = set(), Counter(), None, None
    por_nome = codigos_sp()
    print('municípios na base:', len(por_nome), flush=True)
    # 1) Baixa (ou reaproveita) os arquivos dos dois anos. Se o site da SSP-SP estiver
    #    fora, mantém os dados publicados antes e sai sem erro: o painel continua com
    #    a última versão boa e a verificação de saúde avisa se o atraso ficar grande.
    arquivos, mudou, faltando = {}, False, []
    for ano in (hoje.year, hoje.year - 1):
        try:
            # se o site já falhou no primeiro arquivo, não insiste tanto no segundo
            caminho, novo = baixar(BASE.format(ano), os.path.join(CACHE, f'SPDadosCriminais_{ano}.xlsx'),
                                   tentativas=2 if faltando else 5)
            arquivos[ano] = caminho
            mudou = mudou or novo
            print('arquivo', ano, os.path.getsize(caminho) // 1_000_000, 'MB', '(novo)' if novo else '(do cache)', flush=True)
        except NaoPublicado as e:
            if ano == hoje.year:
                print('arquivo', ano, 'ainda não publicado', flush=True)
            else:
                faltando.append(f'{ano}: {e}')
        except FonteIndisponivel as e:
            faltando.append(f'{ano}: {e}')
    if faltando or not arquivos:
        motivo = '; '.join(faltando) or 'nenhum arquivo publicado'
        aviso(f'SSP-SP indisponível; mantidos os dados anteriores de dados/oficial ({motivo})')
        registrar_saude(ROBO, False, motivo, limite_dias=21)
        return
    idx_path = os.path.join(SAIDA, 'indice.json')
    anterior = _ultima_atualizacao(idx_path)
    if not mudou and anterior and (hoje - anterior).days < 30:
        print('arquivos da SSP-SP sem mudança desde', anterior, '; nada a refazer', flush=True)
        registrar_saude(ROBO, True, f'sem mudança na fonte desde {anterior}', limite_dias=21)
        return

    # 2) Processa
    for ano, caminho in arquivos.items():
        wb = openpyxl.load_workbook(caminho, read_only=True)
        for ws in wb.worksheets:
            it = ws.iter_rows(values_only=True)
            cab = next(it, None)
            if not cab or 'RUBRICA' not in cab: continue
            ix = {str(c).strip().upper(): i for i, c in enumerate(cab) if c}
            g = lambda row, c: row[ix[c]] if c in ix and ix[c] < len(row) else None
            col_data = next((c for c in ('DATA_OCORRENCIA_BO', 'DATA_OCORRENCIA', 'DATA_FATO', 'DATA_REGISTRO') if c in ix), None)
            print('  colunas', ws.title, list(ix)[:32], '| data em', col_data, flush=True)
            n, amostra = 0, 0
            for row in it:
                bruto = g(row, col_data)
                d = data(bruto)
                if amostra < 3: print('    exemplo de data:', repr(bruto), '->', d, flush=True); amostra += 1
                if not d or d < inicio or d > hoje: continue
                rub, nat = g(row, 'RUBRICA'), g(row, 'NATUREZA_APURADA')
                rubricas[str(rub)] += 1
                cat = categoria(rub, nat)
                if not cat: continue
                chave = (g(row, 'NUM_BO'), g(row, 'ANO_BO'), g(row, 'NOME_DELEGACIA'), cat)
                if chave in vistos: continue
                vistos.add(chave)
                ibge = str(g(row, 'COD IBGE') or '').split('.')[0]
                if not ibge.isdigit() or len(ibge) != 7:
                    ibge = por_nome.get(norm(g(row, 'NOME_MUNICIPIO_CIRCUNSCRICAO') or g(row, 'NOME_MUNICIPIO')), '')
                if not ibge: continue
                m = mun[ibge]
                m['cats'][cat] += 1
                bai = titulo(g(row, 'BAIRRO'))
                if bai: m['bairros'][bai][cat] += 1
                lat, lng = num(g(row, 'LATITUDE')), num(g(row, 'LONGITUDE'))
                if lat and lng and -26 < lat < -19 and -54 < lng < -44:
                    if cat in GRADE:
                        m['grade'][cat][(round(lat / CELULA) * CELULA, round(lng / CELULA) * CELULA)] += 1
                    else:
                        m['pontos'].append([round(lat, 5), round(lng, 5), cat, int(d.strftime('%Y%m%d')), titulo(rub)[:60]])
                minimo = d if not minimo or d < minimo else minimo
                maximo = d if not maximo or d > maximo else maximo
                n += 1
            print('  aba', ws.title, n, 'ocorrências no período', flush=True)
        wb.close()
    if not mun:
        aviso('SSP-SP: arquivos baixados, mas nenhuma ocorrência reconhecida (formato mudou?); mantidos os dados anteriores')
        registrar_saude(ROBO, False, 'formato do arquivo não reconhecido', limite_dias=21)
        return
    print('rubricas mais comuns:', rubricas.most_common(40))
    os.makedirs(SAIDA, exist_ok=True)
    periodo = f'{minimo:%d/%m/%Y} a {maximo:%d/%m/%Y}'
    indice = json.load(open(idx_path)) if os.path.exists(idx_path) else {}
    for ibge, m in mun.items():
        saida = {
            'fonte': 'SSP-SP, boletins de ocorrência (dados abertos)', 'orgao': 'SSP-SP', 'periodo': periodo,
            'atualizado': hoje.isoformat(), 'cats': dict(m['cats']),
            'bairros': {k: dict(v) for k, v in sorted(m['bairros'].items(), key=lambda kv: -sum(kv[1].values()))[:400]},
            # crimes contra a vida e estupro: todos; tráfico: os 1.500 mais recentes
            'pontos': [p for p in m['pontos'] if p[2] != 'trafico'] + sorted((p for p in m['pontos'] if p[2] == 'trafico'), key=lambda p: -p[3])[:1500],
            'grade': {c: [[round(k[0], 4), round(k[1], 4), n] for k, n in v.most_common(12000)] for c, v in m['grade'].items()},
        }
        json.dump(saida, open(os.path.join(SAIDA, f'{ibge}.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
        indice[ibge] = {'uf': 'SP', 'orgao': 'SSP-SP', 'periodo': periodo, 'total': sum(m['cats'].values())}
    json.dump(indice, open(idx_path, 'w'), ensure_ascii=False, separators=(',', ':'))
    cap = mun.get('3550308')
    print('municípios:', len(mun), 'período', periodo, '| capital:', dict(cap['cats']) if cap else None)
    registrar_saude(ROBO, True, f'{len(mun)} municípios, {periodo}', limite_dias=21)


def _ultima_atualizacao(idx_path):
    """Data do último processamento bem-sucedido (campo atualizado do arquivo da capital)."""
    try:
        d = json.load(open(os.path.join(os.path.dirname(idx_path), '3550308.json'), encoding='utf-8'))
        return datetime.date.fromisoformat(d['atualizado'])
    except Exception:
        return None

if __name__ == '__main__':
    main()
