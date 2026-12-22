"""
Serviços públicos de emergência do Brasil inteiro, para o painel achar os mais
próximos de cada unidade Shopee (e de qualquer ponto do mapa).

Fontes:
1. Saúde: CNES (Cadastro Nacional de Estabelecimentos de Saúde, Ministério da
   Saúde, dados abertos). Só estabelecimentos ativos, públicos ou que atendem
   pelo SUS, com coordenada: hospitais, pronto-socorros/UPAs e UBS/postos.
2. Polícia Militar, Polícia Civil, Guarda Municipal, Corpo de Bombeiros e
   outras forças: OpenStreetMap (extrato do Brasil do Geofabrik), amenity=police
   e amenity=fire_station. O tipo da polícia sai do nome/operador.

Saída: dados/servicos/<UF>.json
  { atualizadoEm, fontes: {cnes, osm}, campos, itens: [[cat, nome, lat, lng, ibge, sub, tel, end, h24], ...] }
  cat: PM, PC, GM, BOMBEIROS, OUTRA_POLICIA, HOSPITAL, PRONTO, UBS
  dados/servicos/indice.json  { atualizadoEm, ufs: { UF: { cat: qtd } } }

Uso: python scripts/servicos_publicos.py [--pbf brasil.osm.pbf] [--sem-osm] [--sem-cnes] [--cnes-csv arquivo.csv]
Precisa do osmium-tool para a parte do OSM (apt install osmium-tool).
"""
import argparse
import csv
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(__file__))
from rede import FonteIndisponivel, aviso, baixar, registrar_saude  # noqa: E402

URL_CNES = 'https://s3.sa-east-1.amazonaws.com/ckan.saude.gov.br/CNES/cnes_estabelecimentos.zip'
URL_PBF = 'https://download.geofabrik.de/south-america/brazil-latest.osm.pbf'
URL_MUN = ('https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/malhas_municipais/'
           'municipio_2022/Brasil/BR/BR_Municipios_2022.zip')
SAIDA = 'dados/servicos'
CAMPOS = ['cat', 'nome', 'lat', 'lng', 'ibge', 'sub', 'tel', 'end', 'h24']

UF_COD = {'11': 'RO', '12': 'AC', '13': 'AM', '14': 'RR', '15': 'PA', '16': 'AP', '17': 'TO', '21': 'MA', '22': 'PI',
          '23': 'CE', '24': 'RN', '25': 'PB', '26': 'PE', '27': 'AL', '28': 'SE', '29': 'BA', '31': 'MG', '32': 'ES',
          '33': 'RJ', '35': 'SP', '41': 'PR', '42': 'SC', '43': 'RS', '50': 'MS', '51': 'MT', '52': 'GO', '53': 'DF'}

# Tipos de estabelecimento do CNES (TP_UNIDADE) que interessam numa emergência
TIPOS_CNES = {
    '5': ('HOSPITAL', 'Hospital geral'), '7': ('HOSPITAL', 'Hospital especializado'), '15': ('HOSPITAL', 'Unidade mista'),
    '20': ('PRONTO', 'Pronto-socorro geral'), '21': ('PRONTO', 'Pronto-socorro especializado'), '73': ('PRONTO', 'Pronto atendimento (UPA)'),
    '1': ('UBS', 'Posto de saúde'), '2': ('UBS', 'UBS / centro de saúde'), '4': ('UBS', 'Policlínica'),
}


def dentro_do_brasil(lat, lng):
    return -34.0 < lat < 5.5 and -74.1 < lng < -28.6


def titulo(s):
    """CNES vem em caixa alta: 'UPA CIDADE TIRADENTES' -> 'UPA Cidade Tiradentes'."""
    s = re.sub(r'\s+', ' ', str(s or '').strip())
    if not s or s != s.upper():
        return s
    menores = {'DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'NA', 'NO'}
    siglas = {'UBS', 'UPA', 'AMA', 'PS', 'USF', 'ESF', 'CAPS', 'SUS', 'UTI', 'HC', 'II', 'III', 'IV', 'VI', 'VII', 'AME', 'CS', 'PSF', 'SAMU', 'UBSF'}
    out = []
    for i, p in enumerate(s.split(' ')):
        if p in siglas or re.fullmatch(r'[IVX]+', p):
            out.append(p)
        elif p in menores and i:
            out.append(p.lower())
        else:
            out.append(p[:1] + p[1:].lower())
    return ' '.join(out)


def telefone(s):
    s = re.sub(r'\s+', ' ', str(s or '').strip())
    return '' if len(re.sub(r'\D', '', s)) < 8 else s


def ler_cnes(caminho_csv):
    itens, data = [], ''
    with open(caminho_csv, encoding='latin1', newline='') as f:
        for row in csv.DictReader(f, delimiter=';'):
            tipo = TIPOS_CNES.get((row.get('TP_UNIDADE') or '').strip())
            if not tipo or (row.get('CO_MOTIVO_DESAB') or '').strip():
                continue
            publico = (row.get('CO_NATUREZA_JUR') or '')[:1] == '1'
            if not (publico or (row.get('CO_AMBULATORIAL_SUS') or '').upper() == 'SIM'):
                continue
            try:
                lat, lng = float(row['NU_LATITUDE']), float(row['NU_LONGITUDE'])
            except (TypeError, ValueError, KeyError):
                continue
            if not dentro_do_brasil(lat, lng):
                continue
            ibge = (row.get('CO_IBGE') or '').strip()
            uf = UF_COD.get(ibge[:2]) or UF_COD.get((row.get('CO_UF') or '').strip())
            if not uf:
                continue
            nome = titulo(row.get('NO_FANTASIA') or row.get('NO_RAZAO_SOCIAL'))
            if not nome:
                continue
            end = ', '.join(x for x in [titulo(row.get('NO_LOGRADOURO')), (row.get('NU_ENDERECO') or '').strip(),
                                         titulo(row.get('NO_BAIRRO'))] if x and x.upper() not in ('S/N', 'SN'))
            h24 = 1 if '24 HORAS' in (row.get('DS_TURNO_ATENDIMENTO') or '').upper() else 0
            itens.append((uf, [tipo[0], nome, round(lat, 5), round(lng, 5), ibge, tipo[1], telefone(row.get('NU_TELEFONE')), end, h24]))
    return itens, data


# ---------- OpenStreetMap: polícias, guarda e bombeiros ----------

RE_GM = re.compile(r'guarda\s+(civil\s+)?municipal|guarda\s+civil|\bg\.?c\.?m\b|\bgcm\b|guarda\s+metropolitana|pol[ií]cia\s+municipal|\bguarda\b', re.I)
# Não é atendimento ao público numa emergência: presídio, cadeia, fórum, Detran, posto fiscal, guarita de condomínio...
RE_FORA = re.compile(r'pres[ií]dio|penitenci[aá]ri|\bcadeia\b|pol[ií]cia\s+penal|\bf[oó]rum\b|\bdetran\b|posto\s+fiscal|guarita|recep[çc][aã]o|'
                     r'defesa\s+civil|p[aá]tio\s+de|academia\s+de\s+pol[ií]cia|\bseguran[çc]a\s+privada|portaria|centro\s+de\s+deten', re.I)
RE_BOMB = re.compile(r'bombeir|\bcbm\w*\b|\bgbm\b|\bsgb\b|\bbbm\b|brigada\s+de\s+inc[eê]ndio', re.I)
RE_FED = re.compile(r'pol[ií]cia\s+federal|\bdpf\b|rodovi[aá]ria\s+federal|\bprf\b|\bpf\b|for[çc]a\s+nacional|\bdelegacia\s+da\s+pol[ií]cia\s+federal', re.I)
RE_PC = re.compile(r'pol[ií]cia\s+c[ií]vil|pol[ií]cia\s+judici[aá]ria|delegacia|\bd\.?p\.?\b|\bdp\b|distrito\s+policial|\bdeam\b|\bddm\b|\bdhpp\b|\bdeic\b|\bdenarc\b|'
                   r'plant[aã]o\s+policial|\bcentral\s+de\s+flagrante|\bdelpol\b|\bpcerj\b|\bpc[a-z]{2}\b|\bdepol\b|\bdrp\b|\bdel\.?\s|\binstituto\s+m[eé]dico\s+legal|\biml\b', re.I)
RE_PM = re.compile(r'pol[ií]cia\s+militar|batalh[aã]o|\bbpm\b|\bbpm\w*\b|\b\d+\s*[ºª°o]?\s*bpm|companhia|\bcia\b|\bcpm\b|\bpm\b|\bpm[a-z]{2,3}\b|\bdpo\b|cabine\s+(de\s+)?pol|base\s+de\s+seguran[çc]a|pol[ií]cia\s+ambiental|'
                   r'base\s+comunit|base\s+m[oó]vel|destacamento|r[aá]dio\s*patrulha|pelot[aã]o|\bronda\b|\brota\b|\bcopom\b|'
                   r'\bdpm\b|\bgpm\b|\bppm\b|\bcpa\b|\bbope\b|\bupp\b|pol[ií]cia\s+rodovi[aá]ria(?!\s+federal)|'
                   r'policiamento|brigada\s+militar|\bbm\b', re.I)


def classificar_policia(tags):
    """Tipo de uma amenity=police do OSM pelo nome, operador e nome oficial."""
    texto = ' | '.join(str(tags.get(k) or '') for k in ('name', 'official_name', 'short_name', 'alt_name', 'operator', 'police', 'description'))
    if RE_FORA.search(texto):
        return None
    if RE_BOMB.search(texto):
        return 'BOMBEIROS'
    if RE_FED.search(texto):
        return 'OUTRA_POLICIA'
    if RE_GM.search(texto) and not re.search(r'pol[ií]cia\s+(militar|civil)', texto, re.I):
        return 'GM'
    if RE_PC.search(texto) and not re.search(r'pol[ií]cia\s+militar|batalh[aã]o|\bbpm\b', texto, re.I):
        return 'PC'
    if RE_PM.search(texto):
        return 'PM'
    return 'OUTRA_POLICIA'


def sub_policia(cat, tags):
    return {'PM': 'Polícia Militar', 'PC': 'Polícia Civil', 'GM': 'Guarda Municipal', 'BOMBEIROS': 'Corpo de Bombeiros'}.get(cat) \
        or ('Polícia Federal / PRF' if RE_FED.search(' '.join(str(v) for v in tags.values())) else 'Polícia (tipo não informado no mapa)')


def nome_padrao(cat):
    return {'PM': 'Polícia Militar', 'PC': 'Delegacia de Polícia Civil', 'GM': 'Guarda Municipal',
            'BOMBEIROS': 'Corpo de Bombeiros', 'OUTRA_POLICIA': 'Posto policial'}[cat]


def filtrar_osm(pbf):
    tmp = tempfile.gettempdir()
    filtrado = os.path.join(tmp, 'servicos_osm.pbf')
    seq = os.path.join(tmp, 'servicos_osm.geojsonseq')
    subprocess.run(['osmium', 'tags-filter', '--overwrite', pbf, 'nwr/amenity=police,fire_station', '-o', filtrado], check=True)
    subprocess.run(['osmium', 'export', '--overwrite', filtrado, '-f', 'geojsonseq', '-o', seq,
                    '--geometry-types=point,polygon'], check=True)
    return seq


def ler_osm(seq):
    import geopandas as gpd
    from shapely.geometry import shape
    linhas, geoms = [], []
    with open(seq, encoding='utf-8') as f:
        for linha in f:
            linha = linha.strip().lstrip('\x1e')
            if not linha:
                continue
            try:
                ft = json.loads(linha)
                g = shape(ft['geometry'])
            except Exception:
                continue
            if g.is_empty:
                continue
            p = ft.get('properties') or {}
            if p.get('disused') or p.get('abandoned') or str(p.get('access') or '') == 'private':
                continue
            cat = 'BOMBEIROS' if p.get('amenity') == 'fire_station' else classificar_policia(p)
            if not cat:
                continue
            if cat == 'BOMBEIROS' and p.get('amenity') == 'fire_station' and re.search(r'brigada|particular|aeroporto|industrial', str(p.get('name') or '') + str(p.get('operator') or ''), re.I) \
                    and not RE_BOMB.search(str(p.get('operator') or '') + ' ' + str(p.get('name') or '')):
                continue  # brigada particular de fábrica/aeroporto
            end = ', '.join(x for x in [p.get('addr:street'), p.get('addr:housenumber'), p.get('addr:suburb')] if x)
            linhas.append({'cat': cat, 'nome': str(p.get('name') or p.get('official_name') or '').strip() or nome_padrao(cat),
                           'sub': sub_policia(cat, p), 'tel': telefone(p.get('phone') or p.get('contact:phone')), 'end': end,
                           'h24': 1 if str(p.get('opening_hours') or '').strip() == '24/7' else 0})
            geoms.append(g.representative_point() if g.geom_type != 'Point' else g)
    return gpd.GeoDataFrame(linhas, geometry=geoms, crs=4326)


def osm_por_municipio(pbf):
    import geopandas as gpd
    sys.path.insert(0, os.path.dirname(__file__))
    from bairros_ibge import baixar as baixar_ibge, ler  # noqa: E402
    osm = ler_osm(filtrar_osm(pbf or baixar_ibge(URL_PBF)))
    print(len(osm), 'pontos de polícia/bombeiros no OSM')
    mun = ler(baixar_ibge(URL_MUN))
    c_mun = [c for c in mun.columns if c.upper() == 'CD_MUN'][0]
    mun = mun[[c_mun, 'geometry']].rename(columns={c_mun: 'cd'})
    junto = gpd.sjoin(osm, mun, how='inner', predicate='within')
    itens = []
    for r in junto.itertuples():
        cd = str(r.cd)
        uf = UF_COD.get(cd[:2])
        if not uf:
            continue
        itens.append((uf, [r.cat, r.nome, round(r.geometry.y, 5), round(r.geometry.x, 5), cd[:6], r.sub, r.tel, r.end, r.h24]))
    return itens


def dedupe(lista):
    """Mesmo tipo a menos de ~60 m com o mesmo nome (o OSM às vezes tem o ponto e o prédio)."""
    vistos, out = set(), []
    for it in lista:
        k = (it[0], round(it[2] / 0.0006), round(it[3] / 0.0006), re.sub(r'\W', '', it[1].lower())[:20])
        if k in vistos:
            continue
        vistos.add(k)
        out.append(it)
    return out


def ler_anterior(uf):
    try:
        with open(os.path.join(SAIDA, uf + '.json'), encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pbf')
    ap.add_argument('--cnes-csv')
    ap.add_argument('--sem-osm', action='store_true')
    ap.add_argument('--sem-cnes', action='store_true')
    args = ap.parse_args()
    os.makedirs(SAIDA, exist_ok=True)
    hoje = dt.date.today().isoformat()

    saude, data_cnes, ok_cnes = [], '', False
    if not args.sem_cnes:
        try:
            if args.cnes_csv:
                caminho = args.cnes_csv
            else:
                destino = os.path.join(tempfile.gettempdir(), 'cnes_estabelecimentos.zip')
                destino, _ = baixar(URL_CNES, destino, prazo=1800)
                pasta = os.path.join(tempfile.gettempdir(), 'cnes')
                with zipfile.ZipFile(destino) as z:
                    nome = [n for n in z.namelist() if n.lower().endswith('.csv')][0]
                    z.extract(nome, pasta)
                    info = z.getinfo(nome)
                    data_cnes = '%04d-%02d-%02d' % info.date_time[:3]
                caminho = os.path.join(pasta, nome)
            saude, _ = ler_cnes(caminho)
            ok_cnes = bool(saude)
            print(len(saude), 'estabelecimentos de saúde do CNES')
        except (FonteIndisponivel, OSError, zipfile.BadZipFile, IndexError) as e:
            aviso(f'CNES indisponível hoje ({e}); mantém a saúde dos arquivos anteriores')

    seguranca, ok_osm = [], False
    if not args.sem_osm:
        try:
            seguranca = osm_por_municipio(args.pbf)
            ok_osm = bool(seguranca)
        except Exception as e:  # noqa: BLE001 — falha do OSM não pode derrubar a saúde
            aviso(f'OSM indisponível hoje ({e}); mantém polícia/bombeiros dos arquivos anteriores')

    cats_saude = {'HOSPITAL', 'PRONTO', 'UBS'}
    indice = {'atualizadoEm': hoje, 'campos': CAMPOS, 'ufs': {}}
    for uf in sorted(set(UF_COD.values())):
        ant = ler_anterior(uf) or {}
        ant_itens = ant.get('itens') or []
        fontes = dict(ant.get('fontes') or {})
        if ok_cnes:
            parte_saude = [it for u, it in saude if u == uf]
            fontes['cnes'] = 'CNES / Ministério da Saúde' + (f' (arquivo de {data_cnes})' if data_cnes else '')
        else:
            parte_saude = [it for it in ant_itens if it[0] in cats_saude]
        if ok_osm:
            parte_seg = [it for u, it in seguranca if u == uf]
            fontes['osm'] = f'OpenStreetMap (Geofabrik, {hoje})'
        else:
            parte_seg = [it for it in ant_itens if it[0] not in cats_saude]
        itens = dedupe(parte_seg) + dedupe(parte_saude)
        if not itens:
            continue
        cont = {}
        for it in itens:
            cont[it[0]] = cont.get(it[0], 0) + 1
        indice['ufs'][uf] = cont
        with open(os.path.join(SAIDA, uf + '.json'), 'w', encoding='utf-8') as f:
            json.dump({'atualizadoEm': hoje, 'uf': uf, 'fontes': fontes, 'campos': CAMPOS, 'itens': itens},
                      f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(SAIDA, 'indice.json'), 'w', encoding='utf-8') as f:
        json.dump(indice, f, ensure_ascii=False, separators=(',', ':'))
    total = {c: sum(v.get(c, 0) for v in indice['ufs'].values()) for c in ['PM', 'PC', 'GM', 'BOMBEIROS', 'OUTRA_POLICIA', 'HOSPITAL', 'PRONTO', 'UBS']}
    print('Total por tipo:', total)
    registrar_saude('servicos_publicos', ok_cnes or ok_osm or args.sem_cnes or args.sem_osm,
                    ', '.join(f'{k} {v}' for k, v in total.items()), limite_dias=45)
    if not indice['ufs']:
        sys.exit('nenhum dado gerado')


if __name__ == '__main__':
    main()
