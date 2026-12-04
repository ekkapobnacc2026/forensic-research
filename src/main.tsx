import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import JSZip from 'jszip';
import { BlobWriter, Reader, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { ArrowDownToLine, ArrowDown, ArrowUpRight, BookOpen, Check, ChevronDown, CircleHelp, Copy, FileText, Filter, Landmark, LoaderCircle, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import './style.css';
import './diagnostics.css';
import './features.css';

type RecordRow = {
  no?: string | number; id?: string; doc_id?: string; doctitle?: string; title?: string; bookNo?: string;
  section?: string; category?: string; publishDate?: string; publish_date?: string;
  pageNo?: string | number; pdf_file?: string; source_url?: string; is_test?: boolean; text?: string;
};
type SearchScope = 'title' | 'content' | 'all';
type GazetteDoc = RecordRow & { key: string; pdfUrl: string; date: Date | null; excerpt?: string; ocrPath?: string; matchedIn: 'title' | 'content' | 'both' };
type KeywordStat = { term: string; count: number };
type QueryGroup = { alternatives: string[]; label: string };
type DatasetFile = { path: string; size: number };
type CacheStatus = { count: number; bytes: number };

const REPO = 'open-law-data-thailand/soc-ratchakitcha';
const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS = Array.from({ length: CURRENT_YEAR - 1884 + 1 }, (_, i) => CURRENT_YEAR - i);
const INITIAL_QUERY = 'ร่ำรวยผิดปกติ; ทรัพย์สินตกเป็นของแผ่นดิน; คำพิพากษาของศาลฎีกาแผนกคดีอาญาของผู้ดำรงตำแหน่งทางการเมือง เรื่อง การแสดงบัญชีรายการทรัพย์สินและหนี้สิน|คำพิพากษาของศาลฎีกาแผนกคดีอาญาของผู้ดำรงตำแหน่งทางการเมือง เรื่อง การแสดงบัญชีรายการทรัพย์สินและหนี้สินของเจ้าหน้าที่ของรัฐ';
const SCOPE_OPTIONS: { id: SearchScope; label: string }[] = [
  { id: 'title', label: 'หัวข้อ' }, { id: 'content', label: 'เนื้อหา' }, { id: 'all', label: 'ทั้งหมด' },
];

function normalize(value: string) {
  return value.normalize('NFKC').replace(/[๐-๙]/g, (n) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(n))).replace(/[\u200B-\u200D\uFEFF\s]/g, '').toLowerCase();
}
function arabicDigits(value: string) { return value.replace(/[๐-๙]/g, (digit) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(digit))); }
function formatYear(year: number) { return String(year); }
function getDate(value?: string) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}
function dateLabel(value?: string) {
  const d = getDate(value);
  if (!d) return value ? arabicDigits(value) : 'ไม่ระบุวันที่';
  return new Intl.DateTimeFormat('th-TH-u-ca-buddhist-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}
function rowToDoc(row: RecordRow, meta?: RecordRow, matchedIn: GazetteDoc['matchedIn'] = 'title', excerpt?: string): GazetteDoc {
  const merged = { ...row, ...meta };
  const url = /^https:\/\//i.test(merged.source_url || '') ? merged.source_url! : '';
  return { ...merged, doctitle: arabicDigits(meta?.doctitle || row.doctitle || row.title || 'ไม่ระบุชื่อเอกสาร'), key: merged.pdf_file || merged.id || `${merged.publishDate}-${merged.no}-${merged.doctitle}`, pdfUrl: url, date: getDate(merged.publishDate || merged.publish_date), matchedIn, excerpt };
}
function fileLabel(path: string) { return path.split('/').pop() || path; }

async function listYearFiles(year: number, folder: 'meta' | 'ocr/openlawdata-ocr'): Promise<DatasetFile[]> {
  const url = `https://huggingface.co/api/datasets/${REPO}/tree/main/${folder}/${year}?recursive=true&expand=false&limit=1000`;
  const response = await fetch(url);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`เชื่อมต่อฐานข้อมูลปี ${formatYear(year + 543)} ไม่สำเร็จ (${response.status})`);
  const entries = await response.json() as Array<{ path?: string; size?: number; type?: string }>;
  return entries.filter((entry) => entry.type === 'file' && /\.jsonl$/i.test(entry.path || '')).map((entry) => ({ path: entry.path!, size: entry.size || 0 })).sort((a, b) => a.path.localeCompare(b.path));
}

const CACHE_DB_NAME = 'gazette-research-cache';
const CACHE_STORE = 'dataset-files';
let cacheDbPromise: Promise<IDBDatabase> | undefined;
function openCacheDb(): Promise<IDBDatabase> {
  if (!('indexedDB' in window)) return Promise.reject(new Error('เบราว์เซอร์นี้ไม่รองรับที่เก็บข้อมูลในเครื่อง'));
  if (!cacheDbPromise) cacheDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(CACHE_DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(CACHE_STORE, { keyPath: 'path' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('เปิดฐานข้อมูลในเครื่องไม่สำเร็จ'));
  });
  return cacheDbPromise;
}
async function readCachedBlob(path: string): Promise<Blob | undefined> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(CACHE_STORE, 'readonly').objectStore(CACHE_STORE).get(path);
    request.onsuccess = () => resolve(request.result?.blob as Blob | undefined);
    request.onerror = () => reject(request.error);
  });
}
async function writeCachedBlob(path: string, blob: Blob) {
  const db = await openCacheDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(CACHE_STORE, 'readwrite');
    transaction.objectStore(CACHE_STORE).put({ path, blob, size: blob.size, savedAt: Date.now() });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('บันทึกข้อมูลลงเครื่องไม่สำเร็จ'));
    transaction.onabort = () => reject(transaction.error || new Error('พื้นที่จัดเก็บในเครื่องอาจไม่เพียงพอ'));
  });
}
async function getCacheStatus(): Promise<CacheStatus> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(CACHE_STORE, 'readonly').objectStore(CACHE_STORE).getAll();
    request.onsuccess = () => {
      const files = request.result as Array<{ size?: number }>;
      resolve({ count: files.length, bytes: files.reduce((sum, file) => sum + (file.size || 0), 0) });
    };
    request.onerror = () => reject(request.error);
  });
}
async function clearLocalCache() {
  const db = await openCacheDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(CACHE_STORE, 'readwrite');
    transaction.objectStore(CACHE_STORE).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
function parseTerms(query: string): QueryGroup[] {
  return query.split(/[;\n]+/).map((raw) => ({ label: raw.trim(), alternatives: raw.split('|').map((term) => normalize(term.trim())).filter(Boolean) })).filter((group) => group.alternatives.length > 0);
}
function matchesAll(text: string, groups: QueryGroup[]) { return groups.every((group) => group.alternatives.some((term) => text.includes(term))); }
function matchedKeywordLabels(text: string, groups: QueryGroup[]) { return groups.filter((group) => group.alternatives.some((term) => text.includes(term))).map((group) => group.label); }
function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function excerptFor(text: string, terms: string[]) {
  const needle = terms[0] || '';
  const normalized = normalize(text);
  const foundAt = needle ? normalized.indexOf(needle) : -1;
  if (foundAt < 0) return arabicDigits(text.replace(/\s+/g, ' ').trim().slice(0, 190));
  // OCR can include line breaks and spacing, so use a compact excerpt if the normalized offset cannot map exactly.
  const compact = text.replace(/\s+/g, ' ').trim();
  const originalAt = compact.toLowerCase().indexOf(terms[0]);
  const start = Math.max(0, originalAt >= 0 ? originalAt - 72 : foundAt - 72);
  return arabicDigits(`${start > 0 ? '…' : ''}${compact.slice(start, start + 190)}${start + 190 < compact.length ? '…' : ''}`);
}

async function readJsonl(path: string, onRow: (row: RecordRow) => boolean | void) {
  const cached = await readCachedBlob(path).catch(() => undefined);
  let body: ReadableStream<Uint8Array> | null = cached ? cached.stream() as ReadableStream<Uint8Array> : null;
  if (!body) {
    const response = await fetch(`https://huggingface.co/datasets/${REPO}/resolve/main/${path}`);
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`อ่านไฟล์ ${fileLabel(path)} ไม่สำเร็จ (${response.status})`);
    body = response.body;
  }
  if (!body) throw new Error('เบราว์เซอร์นี้ไม่รองรับการอ่านข้อมูลแบบสตรีม');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const parseLines = (text: string) => {
    const lines = text.split('\n');
    pending = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { if (onRow(JSON.parse(line) as RecordRow) === true) return true; } catch { /* ignore a malformed source row */ }
    }
    return false;
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (parseLines(decoder.decode(value, { stream: true }))) { await reader.cancel(); return true; }
  }
  if (parseLines(decoder.decode())) { await reader.cancel(); return true; }
  if (pending.trim()) { try { if (onRow(JSON.parse(pending) as RecordRow) === true) return true; } catch { /* ignore incomplete trailing row */ } }
  return true;
}

async function downloadYearsToDevice(years: number[], onProgress: (done: number, total: number, file: string) => void) {
  const plans = await Promise.all(years.map(async (year) => [
    ...await listYearFiles(year, 'meta'),
    ...await listYearFiles(year, 'ocr/openlawdata-ocr'),
  ]));
  const unique = new Map<string, DatasetFile>();
  plans.flat().forEach((file) => unique.set(file.path, file));
  const allFiles = [...unique.values()];
  const missing: DatasetFile[] = [];
  for (const file of allFiles) if (!await readCachedBlob(file.path).catch(() => undefined)) missing.push(file);
  const totalBytes = missing.reduce((sum, file) => sum + file.size, 0);
  if (!missing.length) return { downloaded: 0, skipped: allFiles.length, status: await getCacheStatus() };
  if (!totalBytes) throw new Error('ไม่สามารถอ่านขนาดไฟล์จาก Hugging Face ได้ กรุณาลองใหม่');

  if (navigator.storage?.estimate) {
    const estimate = await navigator.storage.estimate();
    const available = (estimate.quota || 0) - (estimate.usage || 0);
    if (estimate.quota && totalBytes > available * 0.9) {
      throw new Error(`พื้นที่จัดเก็บเบราว์เซอร์ไม่พอสำหรับข้อมูลประมาณ ${formatBytes(totalBytes)} (เหลือประมาณ ${formatBytes(Math.max(0, available))}) ลองเลือกปีน้อยลง หรือล้างข้อมูลเว็บไซต์อื่นก่อน`);
    }
  }
  try { await navigator.storage?.persist?.(); } catch { /* best effort: browsers may deny persistent storage */ }

  let done = 0;
  for (const file of missing) {
    onProgress(done, missing.length, fileLabel(file.path));
    const response = await fetch(`https://huggingface.co/datasets/${REPO}/resolve/main/${file.path}`);
    if (!response.ok) throw new Error(`ดาวน์โหลด ${fileLabel(file.path)} ไม่สำเร็จ (${response.status})`);
    const blob = await response.blob();
    const sample = await blob.slice(0, 70).text();
    if (sample.startsWith('version https://git-lfs.github.com/spec/v1')) throw new Error(`${fileLabel(file.path)} ได้รับ Git LFS pointer แทนข้อมูลจริง ลองใหม่อีกครั้ง`);
    await writeCachedBlob(file.path, blob);
    done++;
    onProgress(done, missing.length, fileLabel(file.path));
  }
  return { downloaded: done, skipped: allFiles.length - missing.length, status: await getCacheStatus() };
}

function guessOcrPath(doc: GazetteDoc) {
  if (doc.ocrPath) return doc.ocrPath;
  const idDate = (doc.id || doc.pdf_file || '').match(/(18\d{2}|19\d{2}|20\d{2})-(\d{2})/);
  const date = (doc.publishDate || doc.publish_date || '').match(/^(\d{4})-(\d{2})/);
  const match = date || idDate;
  return match ? `ocr/openlawdata-ocr/${match[1]}/${match[1]}-${match[2]}.jsonl` : '';
}
function publicationMonth(doc: GazetteDoc) {
  const date = (doc.publishDate || doc.publish_date || doc.pdf_file || doc.id || '').match(/(18\d{2}|19\d{2}|20\d{2})-(\d{2})/);
  return date ? `${date[1]}-${date[2]}` : '';
}
function pdfZipName(doc: GazetteDoc) {
  return (doc.pdf_file || `${doc.id || doc.no || 'document'}.pdf`).replace(/[\\/:*?"<>|]/g, '_');
}
function pdfArchiveCandidates(doc: GazetteDoc) {
  const names = [doc.pdf_file || '', doc.pdfUrl ? new URL(doc.pdfUrl).pathname.split('/').pop() || '' : ''];
  return [...new Set(names.flatMap((name) => [name, decodeURIComponent(name)]).filter(Boolean).map((name) => name.toLowerCase()))];
}
class HubRangeReader extends Reader<undefined> {
  private url: string;
  constructor(url: string, size: number) { super(undefined); this.url = url; this.size = size; }
  async readUint8Array(index: number, length: number) {
    if (index >= this.size || length <= 0) return new Uint8Array();
    const end = Math.min(this.size, index + length) - 1;
    const controller = new AbortController();
    const response = await fetch(this.url, { headers: { Range: `bytes=${index}-${end}` }, signal: controller.signal });
    if (response.status !== 206) {
      controller.abort();
      throw new Error('HTTP byte-range requests are unavailable; refusing to download the full monthly archive');
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== end - index + 1) throw new Error('Incomplete HTTP byte-range response');
    return data;
  }
}
async function monthlyArchive(month: string) {
  const year = month.slice(0, 4);
  const response = await fetch(`https://huggingface.co/api/datasets/${REPO}/tree/main/zip/${year}?recursive=true&expand=false&limit=1000`);
  if (!response.ok) throw new Error(`Archive list unavailable (${response.status})`);
  const files = await response.json() as DatasetFile[];
  const file = files.find((item) => item.path.split('/').pop() === `${month}.zip`);
  return file && file.size > 0 ? { ...file, url: `https://huggingface.co/datasets/${REPO}/resolve/main/${file.path}` } : undefined;
}
async function recoverPdfsFromMonthlyArchives(docs: GazetteDoc[], zip: JSZip, onMonth: (done: number, total: number, month: string) => void) {
  const groups = new Map<string, GazetteDoc[]>();
  for (const doc of docs) {
    const month = publicationMonth(doc);
    if (!month) continue;
    groups.set(month, [...(groups.get(month) || []), doc]);
  }
  const restored = new Set<string>();
  const archiveLookups = new Map<string, ReturnType<typeof monthlyArchive>>();
  let completed = 0;
  for (const [month, monthlyDocs] of groups) {
    onMonth(completed, groups.size, month);
    let reader: ZipReader<unknown> | undefined;
    try {
      if (!archiveLookups.has(month)) archiveLookups.set(month, monthlyArchive(month));
      const archive = await archiveLookups.get(month);
      if (!archive) throw new Error(`No archive found for ${month}`);
      reader = new ZipReader(new HubRangeReader(archive.url, archive.size));
      const entries = await reader.getEntries();
      const byName = new Map<string, FileEntry>();
      for (const entry of entries) {
        if (entry.directory) continue;
        const baseName = entry.filename.split('/').pop()?.toLowerCase() || '';
        if (baseName && !byName.has(baseName)) byName.set(baseName, entry as FileEntry);
      }
      for (const doc of monthlyDocs) {
        const entry = pdfArchiveCandidates(doc).map((name) => byName.get(name) || [...byName.entries()].find(([path]) => path.endsWith(`/${name}`))?.[1]).find(Boolean);
        if (!entry) continue;
        const pdf = await entry.getData(new BlobWriter('application/pdf'));
        if (!pdf.size) continue;
        zip.file(pdfZipName(doc), pdf);
        restored.add(doc.key);
      }
    } catch {
      // Preserve successful direct downloads and keep trying other archive months.
    } finally {
      if (reader) await reader.close().catch(() => undefined);
      completed++;
      onMonth(completed, groups.size, month);
    }
  }
  return restored;
}

async function searchYears(years: number[], terms: QueryGroup[], scope: SearchScope, onProgress: (done: number, total: number, file: string, stage: string) => void) {
  const plans = await Promise.all(years.map(async (year) => ({
    year,
    meta: await listYearFiles(year, 'meta'),
    ocr: scope === 'title' ? [] : await listYearFiles(year, 'ocr/openlawdata-ocr'),
  })));
  const total = plans.reduce((sum, plan) => sum + plan.meta.length + plan.ocr.length, 0);
  if (!total) throw new Error('ไม่พบไฟล์ข้อมูล metadata หรือ OCR ของปีที่เลือก');
  const found = new Map<string, GazetteDoc>();
  const termDocuments = new Map(terms.map((group) => [group.label, new Set<string>()]));
  const countTerms = (docKey: string, text: string) => {
    for (const group of terms) if (group.alternatives.some((term) => text.includes(term))) termDocuments.get(group.label)?.add(docKey);
  };
  let done = 0;

  for (const plan of plans) {
    const metadata = new Map<string, RecordRow>();
    for (const file of plan.meta) {
      const path = file.path;
      onProgress(done, total, fileLabel(path), 'กำลังค้นชื่อเอกสาร');
      await readJsonl(path, (row) => {
        if (row.is_test) return;
        if (row.pdf_file) metadata.set(row.pdf_file, row);
        const title = normalize(row.doctitle || '');
        const docKey = row.pdf_file || row.id || `${plan.year}-${row.no || row.doctitle || ''}`;
        if (scope !== 'content') countTerms(docKey, title);
        if (scope !== 'content' && matchesAll(title, terms)) {
          const doc = rowToDoc(row, undefined, 'title');
          found.set(doc.key, doc);
        }
      });
      done++;
      onProgress(done, total, fileLabel(path), 'กำลังค้นชื่อเอกสาร');
    }
    for (const file of plan.ocr) {
      const path = file.path;
      onProgress(done, total, fileLabel(path), 'กำลังค้นข้อความ OCR');
      await readJsonl(path, (row) => {
        const body = typeof row.text === 'string' ? row.text : '';
        const meta = row.pdf_file ? metadata.get(row.pdf_file) : undefined;
        const title = meta?.doctitle || row.doctitle || row.title || '';
        const searchableText = scope === 'all' ? `${title}\n${body}` : body;
        if (!body) return;
        const normalizedText = normalize(searchableText);
        const docKey = row.pdf_file || row.id || `${plan.year}-${row.doctitle || row.title || ''}`;
        countTerms(docKey, normalizedText);
        if (!matchesAll(normalizedText, terms)) return;
        const doc = rowToDoc(row, meta, 'content', excerptFor(body, terms.flatMap((group) => group.alternatives)));
        doc.ocrPath = path;
        const prior = found.get(doc.key);
        doc.matchedIn = prior?.matchedIn === 'title' ? 'both' : 'content';
        found.set(doc.key, doc);
      });
      done++;
      onProgress(done, total, fileLabel(path), 'กำลังค้นข้อความ OCR');
    }
  }
  const results = [...found.values()];
  results.sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0));
  const keywordStats = terms.map((group) => ({ term: group.label, count: termDocuments.get(group.label)?.size || 0 }));
  return { results, filesScanned: done, keywordStats };
}

function App() {
  const [years, setYears] = useState<number[]>([CURRENT_YEAR]);
  const [yearPickerOpen, setYearPickerOpen] = useState(false);
  const [yearFilter, setYearFilter] = useState('');
  const [query, setQuery] = useState(INITIAL_QUERY);
  const [scope, setScope] = useState<SearchScope>('all');
  const [results, setResults] = useState<GazetteDoc[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, file: '', stage: '' });
  const [scanned, setScanned] = useState(0);
  const [keywordStats, setKeywordStats] = useState<KeywordStat[]>([]);
  const [cacheStatus, setCacheStatus] = useState<CacheStatus>({ count: 0, bytes: 0 });
  const [cacheLoading, setCacheLoading] = useState(false);
  const [cacheProgress, setCacheProgress] = useState({ done: 0, total: 0, file: '' });
  const [cacheMessage, setCacheMessage] = useState('');
  const [cacheError, setCacheError] = useState('');
  const [ocrDoc, setOcrDoc] = useState<GazetteDoc | null>(null);
  const [ocrText, setOcrText] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [zipLoading, setZipLoading] = useState(false);
  const [zipMode, setZipMode] = useState<'pdf' | 'ocr' | null>(null);
  const [zipProgress, setZipProgress] = useState({ done: 0, total: 0 });
  const [zipError, setZipError] = useState('');
  const [showHelp, setShowHelp] = useState(false);
  const [sortNewest, setSortNewest] = useState(true);

  useEffect(() => { getCacheStatus().then(setCacheStatus).catch(() => undefined); }, []);

  const filteredYears = useMemo(() => YEAR_OPTIONS.filter((year) => String(year + 543).includes(yearFilter.trim()) || String(year).includes(yearFilter.trim())), [yearFilter]);
  const sorted = useMemo(() => [...results].sort((a, b) => {
    const diff = (a.date?.getTime() || 0) - (b.date?.getTime() || 0);
    return sortNewest ? -diff : diff;
  }), [results, sortNewest]);

  const toggleYear = (year: number) => setYears((current) => current.includes(year) ? current.filter((item) => item !== year) : [...current, year].sort((a, b) => b - a));
  const downloadToDevice = async () => {
    if (!years.length) return;
    setCacheLoading(true); setCacheError(''); setCacheMessage(''); setCacheProgress({ done: 0, total: 0, file: '' });
    try {
      const result = await downloadYearsToDevice(years, (done, total, file) => setCacheProgress({ done, total, file }));
      setCacheStatus(result.status);
      setCacheMessage(result.downloaded ? `บันทึกข้อมูล ${result.downloaded} ไฟล์ลงเครื่องแล้ว${result.skipped ? ` (มีอยู่แล้ว ${result.skipped} ไฟล์)` : ''}` : `มีข้อมูลของปีที่เลือกอยู่ในเครื่องแล้ว (${result.skipped} ไฟล์)`);
    } catch (e) { setCacheError(e instanceof Error ? e.message : 'ดาวน์โหลดฐานข้อมูลลงเครื่องไม่สำเร็จ'); }
    finally { setCacheLoading(false); }
  };
  const removeLocalCache = async () => {
    try { await clearLocalCache(); setCacheStatus({ count: 0, bytes: 0 }); setCacheMessage('ล้างฐานข้อมูลที่เก็บไว้ในเครื่องแล้ว'); setCacheError(''); }
    catch { setCacheError('ล้างฐานข้อมูลในเครื่องไม่สำเร็จ'); }
  };
  const readOcrDocument = async (doc: GazetteDoc) => {
    setOcrDoc(doc); setOcrText(''); setOcrError(''); setOcrLoading(true); setCopied(false);
    const path = guessOcrPath(doc);
    if (!path) { setOcrError('ไม่พบข้อมูลปีและเดือนสำหรับหาไฟล์ OCR ของเอกสารนี้'); setOcrLoading(false); return; }
    let foundText = '';
    try {
      await readJsonl(path, (row) => {
        const sameFile = Boolean(doc.pdf_file && row.pdf_file === doc.pdf_file);
        const sameId = Boolean(doc.id && (row.doc_id === doc.id || row.id === doc.id));
        if (sameFile || sameId) { foundText = typeof row.text === 'string' ? row.text : ''; return true; }
        return false;
      });
      if (!foundText) setOcrError('ไม่พบข้อความ OCR ของเอกสารนี้ในไฟล์ที่ระบุ');
      else setOcrText(arabicDigits(foundText));
    } catch (e) { setOcrError(e instanceof Error ? e.message : 'อ่าน OCR ไม่สำเร็จ'); }
    finally { setOcrLoading(false); }
  };
  const copyOcr = async () => {
    try { await navigator.clipboard.writeText(ocrText); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
    catch { setOcrError('คัดลอกอัตโนมัติไม่ได้ กรุณาเลือกข้อความในช่อง OCR แล้วคัดลอก'); }
  };

  const runSearch = async () => {
    const terms = parseTerms(query);
    if (!years.length || !terms.length) return;
    setLoading(true); setHasSearched(true); setError(''); setResults([]); setScanned(0); setKeywordStats([]); setProgress({ done: 0, total: 0, file: '', stage: '' });
    try {
      const result = await searchYears(years, terms, scope, (done, total, file, stage) => setProgress({ done, total, file, stage }));
      setResults(result.results); setScanned(result.filesScanned); setKeywordStats(result.keywordStats);
    } catch (e) { setError(e instanceof Error ? e.message : 'เกิดข้อผิดพลาดในการค้นหา'); }
    finally { setLoading(false); }
  };

  const downloadZip = async () => {
    const docs = results.filter((doc) => doc.pdfUrl);
    if (!docs.length) { setZipError('รายการที่พบไม่มีลิงก์ PDF ในข้อมูลต้นทาง'); return; }
    setZipLoading(true); setZipMode('pdf'); setZipError(''); setZipProgress({ done: 0, total: docs.length });
    const zip = new JSZip();
    const failedDirect: GazetteDoc[] = [];
    try {
      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        try {
          const response = await fetch(doc.pdfUrl, { mode: 'cors' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          if (blob.type && !blob.type.includes('pdf') && !blob.type.includes('octet-stream')) throw new Error('Not a PDF');
          zip.file(pdfZipName(doc), blob);
        } catch { failedDirect.push(doc); }
        setZipProgress({ done: i + 1, total: docs.length + 1 });
      }
      let recovered = new Set<string>();
      if (failedDirect.length) {
        const monthCount = new Set(failedDirect.map(publicationMonth).filter(Boolean)).size;
        setZipProgress({ done: docs.length, total: docs.length + Math.max(1, monthCount) });
        recovered = await recoverPdfsFromMonthlyArchives(failedDirect, zip, (done, total, month) => {
          setZipProgress({ done: docs.length + done, total: docs.length + total });
          setZipError(`บางไฟล์ติด CORS กำลังค้นสำเนา PDF ในคลังรายเดือน ${month}`);
        });
      }
      const errors = failedDirect.filter((doc) => !recovered.has(doc.key)).map((doc) => `${doc.pdf_file || doc.id || doc.no || 'unknown'}: ไม่มี PDF ให้ดึงจากต้นทางหรือคลังรายเดือน — ${doc.pdfUrl}`);
      if (errors.length) zip.file('ดาวน์โหลดไม่สำเร็จ.txt', `รายการที่ดาวน์โหลดไม่สำเร็จ (${errors.length} รายการ)\n` + errors.join('\n'));
      if (Object.keys(zip.files).length) {
        const blob = await zip.generateAsync({ type: 'blob' }, (meta) => setZipProgress({ done: docs.length + (failedDirect.length ? 1 : 0), total: docs.length + 1 }));
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = href; a.download = `ราชกิจจา-ร่ำรวยผิดปกติ-${years.map((year) => year + 543).join('_')}.zip`; a.click();
        window.setTimeout(() => URL.revokeObjectURL(href), 30000);
      }
      setZipError(errors.length ? `สำเร็จ ${docs.length - errors.length}/${docs.length} PDF · ${errors.length} รายการยังดาวน์โหลดไม่ได้ (บันทึกรายชื่อไว้ใน ZIP)` : 'ดาวน์โหลด PDF ครบแล้ว รวมไฟล์ที่ดึงจากคลังรายเดือนให้โดยอัตโนมัติ');
    } catch (e) { setZipError(`สร้าง ZIP ไม่สำเร็จ: ${e instanceof Error ? e.message : 'กรุณาลองใหม่อีกครั้ง'}`); }
    finally { setZipLoading(false); setZipMode(null); }
  };

  const downloadOcrZip = async () => {
    const groups = new Map<string, GazetteDoc[]>();
    for (const doc of results) {
      const path = guessOcrPath(doc);
      if (path) groups.set(path, [...(groups.get(path) || []), doc]);
    }
    if (!groups.size) { setZipError('ไม่พบเอกสารที่มีเส้นทาง OCR สำหรับดาวน์โหลด'); return; }
    setZipLoading(true); setZipMode('ocr'); setZipError(''); setZipProgress({ done: 0, total: groups.size });
    const zip = new JSZip();
    const missing: string[] = [];
    try {
      let completed = 0;
      for (const [path, docs] of groups) {
        const pending = new Map<string, GazetteDoc>();
        for (const doc of docs) {
          if (doc.pdf_file) pending.set(doc.pdf_file, doc);
          if (doc.id) pending.set(doc.id, doc);
          if (doc.doc_id) pending.set(doc.doc_id, doc);
          if (!doc.pdf_file && !doc.id && !doc.doc_id) missing.push(doc.doctitle || 'unknown');
        }
        try {
          if (pending.size) await readJsonl(path, (row) => {
            const key = row.pdf_file || row.doc_id || row.id || '';
            const doc = pending.get(key);
            if (doc && typeof row.text === 'string') {
              const name = `${pdfZipName(doc).replace(/\.pdf$/i, '')}.txt`;
              zip.file(`OCR/${name}`, `Title: ${doc.doctitle || ''}\nPublish date: ${doc.publishDate || doc.publish_date || ''}\nPDF: ${doc.pdf_file || ''}\n\n${arabicDigits(row.text)}`);
              for (const [pendingKey, pendingDoc] of pending) if (pendingDoc.key === doc.key) pending.delete(pendingKey);
            }
            return pending.size === 0;
          });
        } catch { /* Continue exporting other months if one OCR file is unavailable. */ }
        for (const doc of docs) {
          const keys = [doc.pdf_file, doc.id, doc.doc_id].filter((key): key is string => Boolean(key));
          if (keys.length && keys.every((key) => pending.has(key))) missing.push(doc.pdf_file || doc.id || 'unknown');
        }
        completed++;
        setZipProgress({ done: completed, total: groups.size });
      }
      zip.file('README.txt', `OCR files downloaded: ${Object.keys(zip.files).length}\nEach OCR/TXT file contains the complete text and document metadata.\n`);
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = href; a.download = `ราชกิจจา-OCR-${years.map((year) => year + 543).join('_')}.zip`; a.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 30000);
      setZipError(missing.length ? `สร้าง OCR ZIP แล้ว · ไม่พบ OCR ของ ${missing.length} เอกสาร` : `สร้าง OCR ZIP สำเร็จ ${Object.keys(zip.files).length - 1} เอกสาร`);
    } catch (e) { setZipError(`สร้าง OCR ZIP ไม่สำเร็จ: ${e instanceof Error ? e.message : 'กรุณาลองใหม่อีกครั้ง'}`); }
    finally { setZipLoading(false); setZipMode(null); }
  };

  return <main className="app-shell">
    <header className="topbar">
      <a href="#top" className="brand" aria-label="ราชกิจจานุเบกษา หน้าหลัก"><div className="brand-seal"><Landmark size={18} strokeWidth={1.8} /></div><span className="brand-copy"><strong>ราชกิจจานุเบกษา</strong><small>LEGAL DOCUMENT EXPLORER</small></span></a>
      <div className="top-actions"><div className="data-live"><span className="live-dot" /> เชื่อมต่อฐานข้อมูล</div><button className="help-btn" onClick={() => setShowHelp(true)}><CircleHelp size={16} /> วิธีใช้งาน</button></div>
    </header>

    <section className="hero" id="top">
      <div className="hero-noise" /><div className="hero-content">
        <div className="eyebrow"><span className="eyebrow-line" /> ค้นคว้าข้อมูลกฎหมายไทย <span className="eyebrow-en">/ THAILAND LEGAL RESEARCH</span></div>
        <h1>ค้นเอกสาร<br /><span>ราชกิจจานุเบกษา</span></h1>
        <p className="hero-description">ค้นชื่อเรื่องและเนื้อหา OCR ของเอกสารที่เกี่ยวข้องกับการให้ทรัพย์สินตกเป็นของแผ่นดิน<br className="desktop-break" /> จากกรณีร่ำรวยผิดปกติ เลือกปีและคำค้นได้ตามต้องการ</p>
        <div className="hero-foot"><div className="source-mark"><span className="source-icon"><BookOpen size={15} /></span><span>OPEN LAW DATA THAILAND</span></div><span className="hero-separator" /><span className="source-description">ฐานข้อมูลราชกิจจานุเบกษา · เอกสารสาธารณะ</span></div>
      </div>
      <div className="hero-index"><span>เอกสารสาธารณะ</span><strong>1884 — {formatYear(CURRENT_YEAR + 543)}</strong><small>PUBLIC RECORDS</small></div>
    </section>

    <section className="search-section">
      <div className="section-kicker"><span>01</span> กำหนดเงื่อนไขการค้นหา</div>
      <div className="search-card">
        <div className="search-topline"><div><h2>ค้นหาในเอกสาร</h2><p>เลือกหลายปี พิมพ์คำค้น และกำหนดขอบเขตการค้นหาได้</p></div><div className="search-tools"><span className="meta-badge"><ShieldCheck size={14} /> metadata + OCR</span><span className="local-cache-badge"><span className="live-dot" /> เก็บในเครื่อง {cacheStatus.count} ไฟล์ · {formatBytes(cacheStatus.bytes)}</span></div></div>
        <div className="filter-row">
          <div className="year-control"><span className="field-label">ปี พ.ศ. <span className="field-hint">เลือกได้หลายปี</span></span>
            <div className="year-picker-wrap">
              <button type="button" className={`year-trigger ${yearPickerOpen ? 'opened' : ''}`} onClick={() => setYearPickerOpen(!yearPickerOpen)} aria-expanded={yearPickerOpen}>
                <span className="selected-year-chips">{years.length ? <>{years.slice(0, 3).map((year) => <span className="selected-year" key={year}>{formatYear(year + 543)}</span>)}{years.length > 3 && <span className="more-years">+{formatYear(years.length - 3)}</span>}</> : <span className="year-placeholder">เลือกปี พ.ศ.</span>}</span><ChevronDown size={16} />
              </button>
              {yearPickerOpen && <div className="year-menu"><div className="year-menu-top"><strong>เลือกปีที่ต้องการ</strong><button type="button" onClick={() => setYears([])}>ล้างทั้งหมด</button></div><div className="year-filter-wrap"><Search size={14} /><input value={yearFilter} onChange={(e) => setYearFilter(e.target.value)} placeholder="ค้นหาปี พ.ศ." aria-label="ค้นหาปี พ.ศ." /></div><div className="year-options">{filteredYears.map((year) => <label key={year} className="year-option"><input type="checkbox" checked={years.includes(year)} onChange={() => toggleYear(year)} /><span className="year-checkbox"><Check size={11} /></span><span>{formatYear(year + 543)}</span></label>)}</div><div className="year-menu-bottom"><span>เลือกแล้ว {formatYear(years.length)} ปี</span><button type="button" onClick={() => setYearPickerOpen(false)}>เสร็จสิ้น</button></div></div>}
            </div>
          </div>
          <div className="topic-control"><label className="field-label" htmlFor="query-input">หัวข้อ / คำค้น</label><textarea id="query-input" className="query-input" rows={3} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runSearch(); }} placeholder="พิมพ์คำค้น และใช้ ; คั่นคำสำคัญ" />
            <div className="scope-row"><span className="scope-label">ค้นจาก</span><div className="scope-options" role="group" aria-label="ขอบเขตการค้นหา">{SCOPE_OPTIONS.map((item) => <button type="button" key={item.id} className={`scope-option ${scope === item.id ? 'selected' : ''}`} onClick={() => setScope(item.id)} aria-pressed={scope === item.id}>{item.label}</button>)}</div></div>
          </div>
          <button className="search-submit" disabled={loading || termsMissing(query, years)} onClick={runSearch}>{loading ? <LoaderCircle className="spin" size={17} /> : <Search size={17} />}<span>{loading ? 'กำลังค้นหา' : 'ค้นหาเอกสาร'}</span><ArrowUpRight size={15} className="submit-arrow" /></button>
        </div>
        <div className="cache-panel"><div className="cache-panel-copy"><strong>ดาวน์โหลดฐานข้อมูลลงเครื่องก่อนค้น</strong><span>ค้นซ้ำจากข้อมูลในเครื่องได้เร็วขึ้นและลดการดาวน์โหลดซ้ำ · ครั้งแรกอาจใช้เวลาและพื้นที่หลายร้อย MB ต่อปี</span></div><button className="cache-download-btn" onClick={downloadToDevice} disabled={cacheLoading || !years.length}>{cacheLoading ? <><LoaderCircle className="spin" size={15} /> กำลังบันทึก {cacheProgress.done}/{cacheProgress.total}</> : <><ArrowDownToLine size={15} /> ดาวน์โหลด {years.length} ปีลงเครื่อง</>}</button>{cacheStatus.count > 0 && <button className="cache-clear-btn" onClick={removeLocalCache} disabled={cacheLoading}>ล้างข้อมูล</button>}</div>
        {cacheLoading && <div className="cache-progress"><div className="progress-track"><span style={{ width: cacheProgress.total ? `${cacheProgress.done / cacheProgress.total * 100}%` : '2%' }} /></div><span>{cacheProgress.file || 'กำลังตรวจพื้นที่และไฟล์ในฐานข้อมูล'}</span></div>}
        {cacheMessage && <div className="cache-message"><Check size={14} /> {cacheMessage}</div>}{cacheError && <div className="zip-note"><CircleHelp size={14} /> {cacheError}</div>}
        <div className="search-note"><Sparkles size={13} /> ใช้ <b>;</b> คั่นคำค้นที่ต้องพบครบทุกกลุ่ม · ใช้ <b>|</b> คั่นคำทางเลือกในกลุ่มเดียวกัน · ค้นได้ทั้งหัวข้อและเนื้อหา OCR</div>
      </div>
    </section>

    <section className="results-section">
      <div className="results-heading"><div><div className="section-kicker"><span>02</span> ผลการค้นหา</div><div className="result-title-row"><h2>{hasSearched ? 'เอกสารที่เกี่ยวข้อง' : 'เริ่มค้นหาเอกสาร'}</h2>{hasSearched && !loading && !error && <span className="count-pill">{results.length.toLocaleString('th-TH-u-nu-latn')} รายการ</span>}</div></div>
        {hasSearched && results.length > 1 && <button className="sort-btn" onClick={() => setSortNewest(!sortNewest)}><ArrowDown size={14} className={sortNewest ? '' : 'sort-reverse'} /> {sortNewest ? 'ใหม่ไปเก่า' : 'เก่าไปใหม่'}</button>}
      </div>
      {loading && <div className="loading-panel"><div className="loading-head"><span className="loading-orbit"><LoaderCircle size={21} /></span><div><strong>{progress.stage || 'กำลังเตรียมค้นหา'}</strong><span>ค้น {years.length} ปี · อ่านข้อมูลรายเดือนจาก Hugging Face</span></div><span className="progress-count">{progress.done}/{progress.total || '—'}</span></div><div className="progress-track"><span style={{ width: progress.total ? `${(progress.done / progress.total) * 100}%` : '2%' }} /></div><div className="loading-foot"><span>{progress.file || 'กำลังเตรียมข้อมูล…'}</span><span>อาจใช้เวลาสักครู่เมื่อค้นเนื้อหา OCR</span></div></div>}
      {error && <div className="state-panel error-panel"><div className="state-icon"><X size={18} /></div><div><strong>ไม่สามารถค้นหาข้อมูลได้</strong><p>{error}</p><button className="text-action" onClick={runSearch}>ลองอีกครั้ง <ArrowUpRight size={14} /></button></div></div>}
      {!loading && !error && hasSearched && results.length === 0 && <div className="state-panel empty-panel"><div className="state-icon"><Search size={18} /></div><div className="empty-copy"><strong>ไม่พบเอกสารที่มีคำค้นครบทุกวลีในปี {years.map((item) => formatYear(item + 543)).join(' / ')}</strong><p>คำค้นทุกวลีต้องอยู่ในเอกสารฉบับเดียว · จำนวนเอกสารที่พบแยกตามแต่ละวลี:</p>{keywordStats.length > 0 && <div className="keyword-stat-list">{keywordStats.map((stat) => <span className={`keyword-stat ${stat.count === 0 ? 'zero' : ''}`} key={stat.term}><span>{stat.term}</span><b>{stat.count}</b></span>)}</div>}<button className="text-action" onClick={() => { setYearPickerOpen(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>เพิ่มปีค้นหา <ArrowUpRight size={14} /></button></div></div>}
      {!hasSearched && <div className="welcome-panel"><div className="welcome-icon"><Filter size={18} /></div><div><strong>เลือกปีและคำค้น เพื่อเริ่มค้น</strong><p>ค้นได้จากชื่อเอกสาร เนื้อหา OCR หรือค้นทั้งสองส่วน</p></div><div className="welcome-right">พ.ศ. {formatYear(2427)} เป็นต้นไป</div></div>}
      {hasSearched && !loading && !error && results.length > 0 && <>
        <div className="results-summary"><span>ค้นข้อมูลแล้ว {formatYear(scanned)} ไฟล์รายเดือน · {years.map((year) => formatYear(year + 543)).join(' / ')}</span><span className="summary-date">เรียงตามวันประกาศ</span></div>
        <div className="doc-list">{sorted.map((doc, index) => <article className="doc-card" key={`${doc.key}-${index}`}>
          <div className="doc-type"><FileText size={17} strokeWidth={1.6} /><span>เอกสาร</span></div>
          <div className="doc-main"><div className="doc-overline"><span>ราชกิจจานุเบกษา</span><i />{doc.category ? <span>หมวด {doc.category}</span> : <span>{doc.matchedIn === 'both' ? 'ตรงทั้งชื่อและเนื้อหา' : doc.matchedIn === 'content' ? 'พบในเนื้อหา OCR' : 'พบในชื่อเอกสาร'}</span>}</div><h3>{doc.doctitle || 'ไม่ระบุชื่อเอกสาร'}</h3>
            {doc.excerpt && <p className="doc-excerpt">{doc.excerpt}</p>}
            <div className="doc-meta"><span><span className="meta-label">วันที่</span>{dateLabel(doc.publishDate || doc.publish_date)}</span>{doc.bookNo && <span><span className="meta-label">เล่ม</span>{arabicDigits(String(doc.bookNo))}</span>}{doc.section && <span><span className="meta-label">ตอน</span>{arabicDigits(String(doc.section))}</span>}{doc.pageNo && <span><span className="meta-label">หน้า</span>{arabicDigits(String(doc.pageNo))}</span>}</div></div>
          <div className="doc-actions"><button className="ocr-link" onClick={() => readOcrDocument(doc)} title="อ่านและคัดลอกข้อความ OCR"><FileText size={14} /><span>อ่าน OCR</span></button>{doc.pdfUrl ? <a href={doc.pdfUrl} target="_blank" rel="noreferrer" className="pdf-link" title="เปิด PDF ต้นฉบับ"><span className="pdf-icon">PDF</span><span>เอกสารต้นทาง</span><ArrowUpRight size={13} /></a> : <span className="no-pdf">ไม่มีลิงก์ PDF</span>}</div>
        </article>)}</div>
        <div className="download-bar"><div className="download-icon"><ArrowDownToLine size={18} /></div><div className="download-copy"><strong>ดาวน์โหลดเอกสารทั้งหมด</strong><span>ดาวน์โหลด PDF ต้นฉบับ · หากติด CORS จะค้นสำเนา PDF ในคลังรายเดือนให้อัตโนมัติ</span></div><div className="download-actions"><button className="download-btn" onClick={downloadZip} disabled={zipLoading || !results.some((doc) => doc.pdfUrl)}>{zipLoading && zipMode === 'pdf' ? <><LoaderCircle className="spin" size={15} /> กำลังโหลด {zipProgress.done}/{zipProgress.total}</> : <><ArrowDownToLine size={15} /> ZIP PDF <span className="zip-count">{results.filter((doc) => doc.pdfUrl).length}</span></>}</button><button className="ocr-download-btn" onClick={downloadOcrZip} disabled={zipLoading || !results.length}>{zipLoading && zipMode === 'ocr' ? <><LoaderCircle className="spin" size={15} /> กำลังอ่าน OCR {zipProgress.done}/{zipProgress.total}</> : <><FileText size={15} /> ZIP OCR <span className="zip-count">{results.length}</span></>}</button></div></div>
        {zipError && <div className="zip-note"><CircleHelp size={14} /> {zipError}</div>}
        <div className="legal-note"><ShieldCheck size={15} /><span>ผลการค้นหาใช้เพื่อการค้นคว้าเบื้องต้น โปรดตรวจสอบเอกสารฉบับทางการก่อนนำไปอ้างอิงทางกฎหมาย</span></div>
      </>}
    </section>

    <footer className="footer"><div className="footer-brand"><div className="brand-seal small"><Landmark size={14} /></div><span>ราชกิจจานุเบกษา <small>LEGAL DOCUMENT EXPLORER</small></span></div><span>แหล่งข้อมูล <a href={`https://huggingface.co/datasets/${REPO}`} target="_blank" rel="noreferrer">Open Law Data Thailand <ArrowUpRight size={11} /></a></span><span className="footer-right">ข้อมูลเพื่อการค้นคว้า · ไม่ใช่คำปรึกษาทางกฎหมาย</span></footer>
    {ocrDoc && <div className="modal-backdrop" onClick={() => setOcrDoc(null)}><section className="ocr-modal" onClick={(e) => e.stopPropagation()}><button className="modal-close" onClick={() => setOcrDoc(null)} aria-label="ปิด"><X size={17} /></button><div className="modal-kicker">OCR · ข้อความที่ค้นพบ</div><h2>{ocrDoc.doctitle}</h2><div className="ocr-modal-actions">{ocrDoc.pdfUrl && <a href={ocrDoc.pdfUrl} target="_blank" rel="noreferrer" className="pdf-link"><span className="pdf-icon">PDF</span> เปิดเอกสารต้นทาง <ArrowUpRight size={13} /></a>}<button className="copy-ocr-btn" onClick={copyOcr} disabled={ocrLoading || !ocrText}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'คัดลอกแล้ว' : 'คัดลอก OCR ทั้งหมด'}</button></div>{ocrLoading ? <div className="ocr-loading"><LoaderCircle className="spin" size={19} /> กำลังอ่านไฟล์ OCR {fileLabel(guessOcrPath(ocrDoc))}</div> : ocrError ? <div className="ocr-error">{ocrError}</div> : <textarea className="ocr-textarea" readOnly value={ocrText} aria-label="ข้อความ OCR ทั้งหมด" />}</section></div>}
    {showHelp && <div className="modal-backdrop" onClick={() => setShowHelp(false)}><section className="help-modal" onClick={(e) => e.stopPropagation()}><button className="modal-close" onClick={() => setShowHelp(false)} aria-label="ปิด"><X size={17} /></button><div className="modal-kicker">คู่มือการค้นหา</div><h2>ค้นเอกสารอย่างไร</h2><ol><li><strong>เลือกปี พ.ศ.</strong><span>เลือกได้หลายปี ระบบอ่าน metadata และ OCR เฉพาะปีที่เลือก</span></li><li><strong>พิมพ์คำค้น</strong><span>แก้ไขหรือลบคำค้นได้ ใช้ ; คั่นกลุ่มคำค้นที่ต้องพบครบทุกกลุ่ม และใช้ | คั่นคำทางเลือกภายในกลุ่มเดียวกัน</span></li><li><strong>ดาวน์โหลดฐานไว้ในเครื่อง</strong><span>ดาวน์โหลดปีที่เลือกครั้งแรกได้ จากนั้นระบบอ่านข้อมูลจาก IndexedDB ในเบราว์เซอร์เมื่อค้นซ้ำ และล้างข้อมูลได้ทุกเมื่อ</span></li><li><strong>เลือกขอบเขตและอ่านเอกสาร</strong><span>หัวข้อค้นชื่อเรื่อง เนื้อหาค้น OCR และทั้งหมดค้นทั้งคู่ กดอ่าน OCR เพื่อคัดลอกข้อความ หรือเลือกดาวน์โหลด OCR/PDF ของผลลัพธ์เป็น ZIP</span></li></ol><div className="modal-warning"><ShieldCheck size={15} /><span>OCR อาจคลาดเคลื่อน หาก CORS บล็อก PDF ระบบจะลองหาไฟล์สำเนาในคลัง Hugging Face โปรดตรวจสอบเอกสารฉบับทางการก่อนอ้างอิง</span></div><a className="dataset-link" href={`https://huggingface.co/datasets/${REPO}`} target="_blank" rel="noreferrer">ดูรายละเอียดชุดข้อมูล <ArrowUpRight size={14} /></a></section></div>}
  </main>;
}

function termsMissing(query: string, years: number[]) { return !parseTerms(query).length || years.length === 0; }
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
