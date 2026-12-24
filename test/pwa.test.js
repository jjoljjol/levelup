import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const pub = (p) => readFileSync(path.join(ROOT, 'public', p), 'utf8');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name === '.wrangler') continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe('정적 PWA (public/) · 설정 파일 · 브랜드 위생', () => {
  test('PWA 필수 파일이 모두 있다', () => {
    for (const f of [
      'index.html', 'styles.css', 'app.js', 'manifest.json', 'sw.js', 'offline.html', 'robots.txt',
      'icons/icon-192.png', 'icons/icon-512.png',
    ]) {
      assert.ok(existsSync(path.join(ROOT, 'public', f)), `missing public/${f}`);
    }
    const png192 = readFileSync(path.join(ROOT, 'public/icons/icon-192.png'));
    const png512 = readFileSync(path.join(ROOT, 'public/icons/icon-512.png'));
    assert.equal(png192.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(png512.subarray(1, 4).toString('ascii'), 'PNG');
  });

  test('manifest.json: name Levelup · standalone · 192/512 maskable · start_url', () => {
    const m = JSON.parse(pub('manifest.json'));
    assert.match(m.name, /Levelup/);
    assert.equal(m.short_name, 'Levelup');
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, '/');
    assert.equal(m.scope, '/');
    assert.equal(m.theme_color, '#0F172A');
    const sizes = m.icons.map((i) => i.sizes);
    assert.deepEqual(sizes.sort(), ['192x192', '512x512']);
    for (const ic of m.icons) {
      assert.match(ic.type, /image\/png/);
      assert.match(ic.purpose, /maskable/);
      assert.ok(existsSync(path.join(ROOT, 'public', ic.src)));
    }
  });

  test('index.html: CSP default-src self · noindex · manifest · viewport-fit=cover · 하단 탭 4개', () => {
    const html = pub('index.html');
    assert.match(html, /Content-Security-Policy" content="default-src 'self'/);
    assert.match(html, /name="robots" content="noindex/);
    assert.match(html, /rel="manifest" href="\/manifest.json"/);
    assert.match(html, /viewport-fit=cover/);
    assert.match(html, /<script type="module" src="\/app\.js">/);
    for (const tab of ['오늘', '상태판', '다이어리', '설정']) assert.ok(html.includes(tab), tab);
    assert.ok(html.includes('Levelup'));
    assert.ok(html.includes('AIorSI'));
    assert.equal((html.match(/class="tab"/g) || []).length, 4);
  });

  test('sw.js: 앱 셸 캐시 · /api network-first(5초 타임아웃) · offline.html · manifest', () => {
    const sw = pub('sw.js');
    assert.match(sw, /caches\.open\(VERSION\)/);
    assert.match(sw, /\/api\//);
    assert.match(sw, /networkFirstApi/);
    assert.match(sw, /5000/);
    assert.match(sw, /offline\.html/);
    assert.match(sw, /AbortController/);
    assert.match(sw, /\.\/manifest\.json|\/manifest\.json/);
    const html = pub('offline.html');
    assert.match(html, /오프라인/);
    assert.match(html, /Levelup/);
  });

  test('app.js: 데모 fallback 배너 · textContent 렌더(innerHTML 미사용) · 4화면 라우트 · safe link', () => {
    const js = pub('app.js');
    assert.equal(js.includes('innerHTML'), false, 'app.js must not use innerHTML');
    assert.equal(js.includes('document.write'), false);
    assert.match(js, /데모 데이터/);
    assert.match(js, /enterDemo/);
    assert.match(js, /beforeinstallprompt/);
    assert.match(js, /rel: 'noopener noreferrer'|rel="noopener noreferrer"/);
    for (const r of ["'today'", "'board'", "'diary'", "'settings'", "'item'"]) assert.ok(js.includes(r), r);
    assert.match(js, /\/api\/v1\/upsert/);
    assert.match(js, /\/api\/v1\/digest/);
    assert.match(js, /\/api\/v1\/agents/);
    assert.match(js, /\/api\/v1\/auth\/session/);
    // 라이트/다크 테마 변수
    const css = pub('styles.css');
    assert.match(css, /:root\[data-theme="dark"\]/);
    assert.match(css, /env\(safe-area-inset-bottom/);
    assert.match(css, /min-height: 44px/);
    assert.match(css, /@media \(min-width: 768px\)/);
  });

  test('robots.txt Disallow all', () => {
    const r = pub('robots.txt');
    assert.match(r, /User-agent: \*/);
    assert.match(r, /Disallow: \//);
  });

  test('wrangler.toml: Worker levelup-api · D1 binding DB · ASSETS · Cron 5 15 * * *', () => {
    const t = readFileSync(path.join(ROOT, 'wrangler.toml'), 'utf8');
    assert.match(t, /^name = "levelup-api"/m);
    assert.match(t, /^main = "src\/index\.js"/m);
    assert.match(t, /\[assets\]/);
    assert.match(t, /directory = "\.\/public"/);
    assert.match(t, /binding = "ASSETS"/);
    assert.match(t, /run_worker_first = \["\/api\/\*", "\/mcp"\]/);
    assert.match(t, /binding = "DB"/);
    assert.match(t, /database_name = "levelup-db"/);
    assert.match(t, /crons = \["5 15 \* \* \*"\]/);
    // 시크릿 값이 평문으로 들어가면 안 된다
    assert.equal(/HUMAN_PASSCODE\s*=\s*"/.test(t), false);
    assert.equal(/SESSION_SECRET\s*=\s*"/.test(t), false);
  });

  test('migrations/0001_init.sql: 테이블 4개 · 인덱스 8개 · 기본 에이전트 시드', () => {
    const sql = readFileSync(path.join(ROOT, 'migrations/0001_init.sql'), 'utf8');
    for (const tbl of ['items', 'events', 'agents', 'daily_digest']) {
      assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl} `), tbl);
    }
    const idx = sql.match(/CREATE (UNIQUE )?INDEX IF NOT EXISTS \w+/g) || [];
    assert.equal(idx.length, 8, `index count = ${idx.length}`);
    for (const id of ['partygeul', 'buffy', 'muse', 'ddungsseu', 'sim', 'human', 'system']) {
      assert.ok(sql.includes(`'${id}'`), id);
    }
  });

  test('docs/openapi.yaml: 3.1 · 모든 경로 · mcp 아님(REST 정본)', () => {
    const y = readFileSync(path.join(ROOT, 'docs/openapi.yaml'), 'utf8');
    assert.match(y, /^openapi: 3\.1\.0/m);
    for (const p of [
      '/api/v1/upsert:', '/api/v1/items:', '/api/v1/items/{id}:', '/api/v1/items/{id}/events:',
      '/api/v1/items/{id}/status:', '/api/v1/digest:', '/api/v1/digest/{date}:', '/api/v1/auth/session:',
      '/api/v1/agents:', '/api/v1/agents/{id}:', '/api/v1/health:',
    ]) {
      assert.ok(y.includes(p), p);
    }
    for (const s of ['dedup_key', 'followup', 'reopen', 'al_session', 'validation_error', 'reopen_required']) {
      assert.ok(y.includes(s), s);
    }
    assert.ok(!/^\t/m.test(y), 'openapi.yaml must use spaces, not tabs');
  });

  test('scripts/al.sh: 실행 가능 · 필수 서브커맨드', () => {
    const f = path.join(ROOT, 'scripts/al.sh');
    const st = statSync(f);
    assert.ok(st.mode & 0o111, 'scripts/al.sh must be executable');
    const sh = readFileSync(f, 'utf8');
    for (const c of ['health', 'upsert', 'list', 'get', 'event', 'status', 'digest']) {
      assert.ok(sh.includes(`${c})`), c);
    }
    assert.match(sh, /LEVELUP_TOKEN/);
    assert.match(sh, /Authorization: Bearer/);
  });

  test('브랜드·프라이버시 위생: 실명·이메일 없음 · .github/workflows 없음 · 비밀값 없음', () => {
    const files = walk(ROOT).filter((f) => !f.endsWith('.png') && !path.relative(ROOT, f).startsWith(`test${path.sep}`));
    // 실명·이메일 리터럴은 소스에 평문으로 두지 않고 유니코드 이스케이프로만 검사한다.
    const banned = [
      /\u006a\u006f\u006e\u0067\u0062\u006f\u006e\u0067/i,
      /\uBC15\uC885\uBD09/,
      /\u006a\u0062\u0070\u0061\u0072\u006b\u0031\u0031\u0032\u0031/i,
      /\u0070\u0061\u0072\u006b\s*\u006a\u006f\u006e\u0067/i,
    ];
    // 공개 데모 호스트(레포 About·공개 블로그에 이미 올라간 Workers 서브도메인)만 검사에서 제외하고,
    // 그 밖의 개인 문자열은 계속 금지한다.
    const publicDemoHost = /levelup-api\.[a-z0-9-]+\.workers\.dev/g;
    for (const f of files) {
      const rel = path.relative(ROOT, f);
      const text = readFileSync(f, 'utf8').replace(publicDemoHost, 'levelup-api.<demo-host>.workers.dev');
      for (const re of banned) {
        assert.equal(re.test(text), false, `banned pattern ${re} in ${rel}`);
      }
    }
    assert.equal(existsSync(path.join(ROOT, '.github')), false, '.github/workflows must not be created (App 권한 밖)');
    // 에이전트 토큰 원문 패턴(al_ + 32자)이 저장소에 박혀 있으면 안 된다
    const tokenRe = /al_[A-Za-z0-9]{32}/;
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      assert.equal(tokenRe.test(text), false, `hardcoded agent token in ${path.relative(ROOT, f)}`);
    }
  });

  test('package.json: 의존성 0 · test 스크립트 · node:sqlite 플래그', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.match(pkg.scripts.test, /--experimental-sqlite/);
    assert.match(pkg.scripts.test, /--test/);
  });
});
