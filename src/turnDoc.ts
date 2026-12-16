/* v0.213 TURN-ДОКУМЕНТ ОРГАНИЗАТОРА (заказчик: «буду записывать TURN-команду в текстовый
   документ на Яндекс.Диске, а проект будет чекать этот документ при присоединении или
   создании комнаты и подключаться к моему TURN; сначало чекать мой сервер, потом сервер
   Cloudflare игрока; если TURN не заработает — не запускать его; упростить соединение,
   чтобы по дефолту игроку надо было ввести только код комнаты»).

   КАК РАБОТАЕТ:
   • Организатор один раз генерирует креды Cloudflare TURN и кладёт в документ
     на Яндекс.Диске (публичная ссылка «доступ по ссылке»). В документе — строки
     формата игры: логин:пароль@адрес:порт (комментарии — строки с #).
   • Поддерживаются и .txt, и .docx (документ Яндекса, который редактируется прямо
     на Диске и сохраняет ссылку при правках — v0.213): docx распаковывается в
     браузере (zip central directory + DecompressionStream) и из него достаётся текст.
   • КАЖДЫЙ клиент (хост и гости) при создании/входе в комнату сам читает документ
     (кэш 10 минут) и ПРОВЕРЯЕТ каждый TURN боевой пробой (relay-кандидаты через
     RTCPeerConnection, iceTransportPolicy:'relay'). Не заработал — не используется.
   • ПРИОРИТЕТ: документ организатора → своё поле «TURN для жёсткого NAT» → без TURN
     (прямое P2P). Шутник со сломанным TURN в своих опциях загрузку не сломает: пока
     документ читается и работает, его поле игнорируется.
   • Ссылка организатора впечена константой ниже; поле в Опциях её ПЕРЕКРЫВАЕТ
     (для тестов). */

import { bbLog } from './blackbox';

/* Ссылка организатора на документ (Яндекс.Диск, доступ «по ссылке»).
   Впечена в v0.213. Правка документа на Диске меняет содержимое, ссылка та же:
   добавил строку с кредами — игроки получат TURN при следующем входе в комнату. */
export const TURN_DOC_URL_DEFAULT = 'https://disk.yandex.ru/i/ZpaE7qZCtpunsQ';

const DOC_CACHE_KEY = 'retropolia-turn-doc'; // {url, ts, text}
const DOC_TTL = 10 * 60 * 1000; // документ перекачиваем раз в 10 минут
const PROBE_OK_TTL = 30 * 60 * 1000; // положительная проба TURN живёт 30 минут
const PROBE_FAIL_TTL = 2 * 60 * 1000; // отрицательную перепроверяем через 2 минуты
const PROBE_TIMEOUT = 6000; // 6 с на сбор relay-кандидатов

const probeCache = new Map<string, { ok: boolean; ts: number }>();

export interface TurnDocResult {
  specs: string[];
  raw: string;
}

function isYandex(url: string) {
  return /disk\.yandex\.(ru|com)|yadi\.sk/i.test(url);
}

/** Прямая ссылка на файл по публичной ссылке Диска (как в music.ts: открытый API, ключ не нужен). */
async function yandexHref(url: string): Promise<string> {
  const r = await fetch(`https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error(`Яндекс.Диск: HTTP ${r.status} (файл не расшарен «по ссылке»?)`);
  const j = (await r.json()) as { href?: string };
  if (!j.href) throw new Error('Яндекс.Диск: нет прямой ссылки');
  return j.href;
}

/* ---------- DOCX: zip → word/document.xml → текст ---------- */

/** Распаковать docx: читаем central directory zip-а, находим word/document.xml,
 *  надуваем (deflate-raw — нативный DecompressionStream современных браузеров). */
async function docxXml(bytes: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('docx: браузер старый, не умеет распаковывать — пришлите ссылку на .txt');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('docx: zip не распознан');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const td = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (off + 46 > bytes.length || bytes[off] !== 0x50 || bytes[off + 1] !== 0x4b || bytes[off + 2] !== 0x01 || bytes[off + 3] !== 0x02) break;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true);
    const elen = dv.getUint16(off + 30, true);
    const clen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    const name = td.decode(bytes.subarray(off + 46, off + 46 + nlen));
    off += 46 + nlen + elen + clen;
    if (name !== 'word/document.xml') continue;
    const lnlen = dv.getUint16(lho + 26, true);
    const lelen = dv.getUint16(lho + 28, true);
    const data = bytes.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
    if (method === 0) return td.decode(data);
    if (method === 8) {
      const xml = await new Response(new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      return td.decode(xml);
    }
    throw new Error(`docx: метод сжатия ${method} не поддержан`);
  }
  throw new Error('docx: word/document.xml не найден');
}

/** Абзацы docx → строки (текст из <w:t>, сущности раскодируем). */
function xmlToLines(xml: string): string {
  const out: string[] = [];
  for (const p of xml.split(/<w:p[ >]/).slice(1)) {
    const end = p.indexOf('</w:p>');
    const seg = end >= 0 ? p.slice(0, end) : p;
    const txt = [...seg.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
    const un = txt
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
      .replace(/&amp;/g, '&');
    if (un.trim()) out.push(un.trim());
  }
  return out.join('\n');
}

/** Прочитать документ организатора и разобрать TURN-строки. Кэш 10 минут. */
export async function fetchTurnDoc(url: string): Promise<TurnDocResult> {
  const clean = url.trim();
  if (!clean) throw new Error('ссылка не задана');
  try {
    const raw = localStorage.getItem(DOC_CACHE_KEY);
    if (raw) {
      const c = JSON.parse(raw) as { url: string; ts: number; text: string };
      if (c.url === clean && Date.now() - c.ts < DOC_TTL) return { specs: parseSpecs(c.text), raw: c.text };
    }
  } catch { /* кэш битый — читаем заново */ }
  const resp = await fetch(isYandex(clean) ? await yandexHref(clean) : clean);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} (файл не расшарен «по ссылке»?)`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  const docx = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const text = docx ? xmlToLines(await docxXml(bytes)) : new TextDecoder().decode(bytes);
  try {
    localStorage.setItem(DOC_CACHE_KEY, JSON.stringify({ url: clean, ts: Date.now(), text: text.slice(0, 8000) }));
  } catch { /* переполненный диск — без кэша */ }
  bbLog('net', 'turnDoc', { url: clean.slice(0, 60), bytes: bytes.length, specs: parseSpecs(text).length, docx });
  return { specs: parseSpecs(text), raw: text };
}

/** Строки формата «логин:пароль@адрес:порт»; # и пустые — комментарии. */
export function parseSpecs(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (!/^(.+?):(.+?)@(.+)$/.test(line)) continue;
    out.push(line);
  }
  return out;
}

/** Боевая проба TURN: соберём ли relay-кандидаты через этот сервер? */
export function probeTurn(spec: string): Promise<boolean> {
  const key = spec.trim();
  const hit = probeCache.get(key);
  if (hit) {
    const ttl = hit.ok ? PROBE_OK_TTL : PROBE_FAIL_TTL;
    if (Date.now() - hit.ts < ttl) return Promise.resolve(hit.ok);
  }
  const m = key.match(/^(.+?):(.+?)@(.+)$/);
  if (!m) return Promise.resolve(false);
  const [, user, cred, hostport] = m;
  return new Promise<boolean>((resolve) => {
    let done = false;
    let pc: RTCPeerConnection | null = null;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      try { pc?.close(); } catch { /* noop */ }
      probeCache.set(key, { ok, ts: Date.now() });
      bbLog('net', 'turnProbe', { host: hostport, ok, ms: Date.now() - t0 });
      resolve(ok);
    };
    const t0 = Date.now();
    try {
      pc = new RTCPeerConnection({
        iceServers: [{ urls: [`turn:${hostport}`, `turn:${hostport}?transport=tcp`], username: user, credential: cred }],
        iceCandidatePoolSize: 0,
        iceTransportPolicy: 'relay',
      });
      pc.createDataChannel('probe');
      pc.onicecandidate = (e) => {
        if (e.candidate && / relay /.test(e.candidate.candidate)) finish(true);
      };
      pc.onicegatheringstatechange = () => {
        if (pc?.iceGatheringState === 'complete') finish(false);
      };
      void pc.createOffer().then((o) => pc?.setLocalDescription(o)).catch(() => finish(false));
      window.setTimeout(() => finish(false), PROBE_TIMEOUT);
    } catch {
      finish(false);
    }
  });
}

/** TURN-спека для комнаты: документ организатора → своё поле. Только РАБОЧИЕ серверы. */
export async function resolveTurnIce(options: { turnDoc?: string; turn?: string }): Promise<string> {
  const docUrl = (options.turnDoc ?? '').trim() || TURN_DOC_URL_DEFAULT;
  const docSpecs: string[] = [];
  if (docUrl) {
    try {
      docSpecs.push(...(await fetchTurnDoc(docUrl)).specs);
    } catch (e) {
      bbLog('net', 'turnDocFail', { err: String(e).slice(0, 100) });
    }
  }
  const ownSpecs = (options.turn ?? '').trim().split(',').map((s) => s.trim()).filter(Boolean);
  const uniq = [...new Set([...docSpecs, ...ownSpecs])]; // документ — ПЕРВЫМ (выше приоритет ICE)
  if (!uniq.length) return '';
  const results = await Promise.all(uniq.map(async (s) => ({ s, ok: await probeTurn(s) })));
  const good = results.filter((r) => r.ok).map((r) => r.s);
  bbLog('net', 'turnResolved', { doc: docSpecs.length, own: ownSpecs.length, ok: good.length });
  return good.join(',');
}
