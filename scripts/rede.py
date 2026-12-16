"""
Download robusto para os robôs que baixam bases das secretarias estaduais.

Por que existe: os sites oficiais (SSP-SP, ISP-RJ, SSP-RS, Sejusp-MG...) às vezes
ficam fora do ar ou "congelam" no meio de um arquivo de 200 MB. Antes, um único
download parado prendia o robô por 20 minutos e, se o site caía, o job inteiro
falhava sem publicar nada.

O que este módulo faz:
  - tempo limite curto para conectar e para cada bloco lido (um download parado
    é detectado em ~1 minuto, não em 20);
  - novas tentativas com espera crescente e um prazo total por arquivo;
  - retomada do ponto em que parou (cabeçalho Range), quando o site aceita;
  - download condicional (ETag / Last-Modified): com o cache do GitHub Actions,
    um arquivo que não mudou desde a última execução nem é baixado de novo;
  - se o site estiver fora, devolve a última cópia guardada no cache (quando há).

E o registro de saúde dos robôs (dados/saude_robos.json): cada robô anota a
última tentativa e o último sucesso. O job só falha (e só manda e-mail) quando
uma fonte fica sem atualizar por mais dias que o limite, não a cada queda pontual.
"""
import datetime
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request

UA = {'User-Agent': 'Mozilla/5.0 (mapa-seguranca robo)'}
SAUDE = 'dados/saude_robos.json'


class FonteIndisponivel(Exception):
    """O site não respondeu dentro do prazo, mesmo com novas tentativas."""


class NaoPublicado(FonteIndisponivel):
    """O site respondeu que o arquivo não existe (404/410), por exemplo o do ano que acabou de começar."""


def _meta_path(destino):
    return destino + '.meta.json'


def _ler_meta(destino):
    try:
        return json.load(open(_meta_path(destino), encoding='utf-8'))
    except Exception:
        return {}


def baixar(url, destino=None, tentativas=5, timeout=60, prazo=1500, condicional=True, log=None):
    """Baixa `url`. Com `destino`, grava em disco (e reaproveita/retoma) e devolve
    (caminho, mudou); sem `destino`, devolve os bytes.

    - timeout: segundos para conectar e para cada leitura (download parado).
    - prazo: segundos no total para este arquivo, somando as tentativas.
    - condicional: com `destino` já existente, pergunta ao site se o arquivo mudou.

    Se o site não responder e houver cópia anterior em `destino`, devolve a cópia
    com mudou=False e avisa. Sem cópia, levanta FonteIndisponivel.
    """
    log = log or (lambda m: print(m, flush=True))
    inicio = time.monotonic()
    parcial = (destino + '.part') if destino else None
    if destino:
        os.makedirs(os.path.dirname(destino) or '.', exist_ok=True)
    meta = _ler_meta(destino) if destino else {}
    buf = bytearray()
    ultimo_erro = None

    for i in range(tentativas):
        restante = prazo - (time.monotonic() - inicio)
        if restante <= 5:
            break
        cab = dict(UA)
        ja = 0
        if parcial and os.path.exists(parcial):
            ja = os.path.getsize(parcial)
        elif not parcial:
            ja = len(buf)
        if ja:
            cab['Range'] = f'bytes={ja}-'
            if meta.get('etag_parcial'):
                cab['If-Range'] = meta['etag_parcial']
        elif condicional and destino and os.path.exists(destino):
            if meta.get('etag'):
                cab['If-None-Match'] = meta['etag']
            if meta.get('modificado'):
                cab['If-Modified-Since'] = meta['modificado']
        try:
            req = urllib.request.Request(url, headers=cab)
            with urllib.request.urlopen(req, timeout=min(timeout, restante)) as r:
                retomando = ja and r.status == 206
                if ja and not retomando:
                    log(f'  o site não retoma downloads; recomeçando {url}')
                    ja = 0
                    buf = bytearray()
                total = r.headers.get('Content-Length')
                etag, modificado = r.headers.get('ETag'), r.headers.get('Last-Modified')
                if destino:
                    meta['etag_parcial'] = etag
                    out = open(parcial, 'ab' if retomando else 'wb')
                try:
                    while True:
                        if time.monotonic() - inicio > prazo:
                            raise TimeoutError(f'prazo de {prazo}s esgotado')
                        bloco = r.read(1 << 20)
                        if not bloco:
                            break
                        if destino:
                            out.write(bloco)
                        else:
                            buf.extend(bloco)
                finally:
                    if destino:
                        out.close()
                obtido = os.path.getsize(parcial) if destino else len(buf)
                if total and not retomando and obtido < int(total):
                    raise IOError(f'arquivo incompleto ({obtido} de {total} bytes)')
            if not destino:
                return bytes(buf)
            os.replace(parcial, destino)
            json.dump({'etag': etag, 'modificado': modificado, 'url': url,
                       'baixado': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')},
                      open(_meta_path(destino), 'w', encoding='utf-8'))
            return destino, True
        except urllib.error.HTTPError as e:
            if e.code == 304 and destino:
                log(f'  sem mudança desde a última execução: {url}')
                return destino, False
            if e.code == 416 and parcial and os.path.exists(parcial):
                os.remove(parcial)  # pedaço guardado não vale mais; recomeça
            elif e.code in (403, 404, 410):
                ultimo_erro = e
                break  # não adianta insistir
            ultimo_erro = e
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, IOError, OSError) as e:
            ultimo_erro = e
        espera = min(15 * (2 ** i), 120, max(0, prazo - (time.monotonic() - inicio) - 5))
        if i == tentativas - 1:
            log(f'  tentativa {i + 1}/{tentativas} falhou: {url} ({ultimo_erro})')
            break
        log(f'  tentativa {i + 1}/{tentativas} falhou: {url} ({ultimo_erro}); nova tentativa em {int(espera)}s')
        if espera > 0:
            time.sleep(espera)

    if isinstance(ultimo_erro, urllib.error.HTTPError) and ultimo_erro.code in (404, 410):
        raise NaoPublicado(f'{url}: {ultimo_erro}')
    if destino and os.path.exists(destino):
        aviso(f'{url} indisponível ({ultimo_erro}); usando a cópia guardada de {meta.get("baixado", "data desconhecida")}')
        return destino, False
    raise FonteIndisponivel(f'{url}: {ultimo_erro}')


def aviso(msg):
    """Aviso que aparece no resumo da execução do GitHub Actions (sem falhar o job)."""
    print(f'::warning::{msg}' if os.environ.get('GITHUB_ACTIONS') else f'AVISO: {msg}', flush=True)


def registrar_saude(robo, ok, detalhe='', limite_dias=None):
    """Anota em dados/saude_robos.json a tentativa do robô (e o sucesso, se ok)."""
    agora = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
    try:
        saude = json.load(open(SAUDE, encoding='utf-8'))
    except Exception:
        saude = {}
    r = saude.setdefault(robo, {})
    r['ultima_tentativa'] = agora
    r['situacao'] = 'ok' if ok else 'fonte_indisponivel'
    r['detalhe'] = str(detalhe)[:300]
    if ok:
        r['ultimo_sucesso'] = agora
    if limite_dias:
        r['limite_dias'] = limite_dias
    os.makedirs(os.path.dirname(SAUDE), exist_ok=True)
    json.dump(saude, open(SAUDE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1, sort_keys=True)


def verificar_saude(robos):
    """Falha (código 1) só se algum robô passou do limite de dias sem sucesso."""
    try:
        saude = json.load(open(SAUDE, encoding='utf-8'))
    except Exception:
        saude = {}
    agora = datetime.datetime.now(datetime.timezone.utc)
    atrasados = []
    for robo in robos:
        r = saude.get(robo, {})
        limite = r.get('limite_dias') or 21
        ok = r.get('ultimo_sucesso')
        dias = (agora - datetime.datetime.fromisoformat(ok)).days if ok else None
        if dias is None or dias > limite:
            atrasados.append(f'{robo}: {"nunca atualizou" if dias is None else f"{dias} dias sem atualizar"} '
                             f'(limite {limite}); último erro: {r.get("detalhe") or "-"}')
        else:
            print(f'{robo}: ok, último sucesso há {dias} dia(s)')
    for a in atrasados:
        print(f'::error::{a}' if os.environ.get('GITHUB_ACTIONS') else f'ERRO: {a}')
    return 1 if atrasados else 0


if __name__ == '__main__':
    # python scripts/rede.py verificar robo1 robo2 ...
    if len(sys.argv) > 2 and sys.argv[1] == 'verificar':
        sys.exit(verificar_saude(sys.argv[2:]))
    print(__doc__)
