"""Envía el paquete de esta ejecución al comando SSH restringido del servidor.

Este programa usa únicamente la biblioteca estándar de Python. El receptor
verifica los datos firmados por GitHub y la rama antes de cambiar la versión.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def require(condition):
    if not condition:
        raise ValueError('Configuración de publicación no válida')


def request_id(audience):
    endpoint = os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']
    url = urllib.parse.urlsplit(endpoint)
    require(url.scheme == 'https' and url.hostname.endswith('.actions.githubusercontent.com')
            and url.username is None and not url.fragment)
    target = endpoint + ('&' if '?' in endpoint else '?') + urllib.parse.urlencode({'audience': audience})
    req = urllib.request.Request(target, headers={
        'Authorization': 'Bearer ' + os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN'],
        'Accept': 'application/json',
    })
    opener = urllib.request.build_opener(NoRedirect)
    with opener.open(req, timeout=30) as resp:
        token = json.load(resp)['value']
    require(re.fullmatch(r'[A-Za-z0-9_.-]{30,16000}', token))
    return token


def main():
    os.umask(0o077)
    app, branch = sys.argv[1:]
    require(re.fullmatch('[a-z0-9]+', app) and branch in ('main', 'master'))
    require(os.environ['GITHUB_REF'] == 'refs/heads/' + branch)
    sha = os.environ['GITHUB_SHA']
    require(re.fullmatch('[0-9a-f]{40}', sha))
    folder = Path(os.environ['RUNNER_TEMP'])
    package = folder / 'prasoft.tar.gz'
    require(package.is_file() and not package.is_symlink())
    conn = json.loads(os.environ.pop('PRASOFT_SSH'))
    require(set(conn) == {'target', 'known', 'key'})
    require(re.fullmatch(r'[a-z][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]+', conn['target']))
    host = conn['target'].split('@', 1)[1]
    require(re.fullmatch(re.escape(host) + r' ssh-ed25519 [A-Za-z0-9+/=]+', conn['known']))
    with package.open('rb') as f, tempfile.TemporaryDirectory(dir=folder) as temp:
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(block)
        size = f.tell()
        f.seek(0)
        data = dict(sha=sha, bytes=size, sha256=digest.hexdigest(),
                    run=os.environ['GITHUB_RUN_ID'], attempt=os.environ['GITHUB_RUN_ATTEMPT'],
                    access=os.environ.pop('PRASOFT_READ_TOKEN'))
        key, known = Path(temp) / 'id', Path(temp) / 'hosts'
        key.write_text(conn['key'].rstrip() + '\n')
        known.write_text(conn['known'] + '\n')
        ssh = ['/usr/bin/ssh', '-F', '/dev/null', '-T', '-i', str(key),
               '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes',
               '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
               '-o', 'HostKeyAlgorithms=ssh-ed25519',
               '-o', 'UserKnownHostsFile="' + str(known) + '"',
               '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'UpdateHostKeys=no',
               '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
               '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=20',
               '-o', 'ServerAliveCountMax=6', conn['target'], 'publicar-v1']
        data['oidc'] = request_id(':'.join(('prasoft', app, sha, data['sha256'])))
        print('Enviando', app, sha[:12], size, 'bytes', flush=True)
        with subprocess.Popen(ssh, stdin=subprocess.PIPE, env={'PATH': '/usr/bin:/bin', 'LANG': 'C'}) as proc:
            try:
                with proc.stdin:
                    proc.stdin.write((json.dumps(data, separators=(',', ':')) + '\n').encode())
                    shutil.copyfileobj(f, proc.stdin, 1024*1024)
            except BrokenPipeError:
                raise RuntimeError('El servidor rechazó la transferencia') from None
        require(proc.returncode == 0)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Las respuestas HTTP y la línea de control pueden contener tokens.
        sys.exit('No se pudo confirmar la publicación (' + type(exc).__name__ + ').')

