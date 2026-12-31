import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { JobCard, Part, Invoice, BusinessProfile, Technician, JobPart, Customer } from './types';

const HARDCODED_SUPABASE_URL = 'https://emvbsjturokhyjpeoiiv.supabase.co';
const HARDCODED_SUPABASE_KEY = 'sb_publishable_TAPl-LypOTejP6u60giaxA_sk76E7d9';

const INITIAL_BUSINESS_PROFILE: BusinessProfile = {
  shop_name: 'FixMaster Repair & Hardware POS',
  address: 'No. 124, High Level Road, Maharagama, Sri Lanka',
  phone: '+94 77 123 4567 / +94 11 280 9988',
  email: 'service@fixmasterpos.com',
  currency: 'LKR',
  invoice_prefix: 'INV-',
  job_prefix: 'JOB-',
  default_margin: 30,
  receipt_footer_note: '*** THANK YOU FOR YOUR BUSINESS ***',
  receipt_terms: '30-day warranty applies to replaced parts with this original receipt.',
};

export const INITIAL_TECHNICIANS: Technician[] = [
  { id: 'tech-1', name: 'Saman Kumara', specialization: 'Senior Motor & Engine Specialist', phone: '0771234567', status: 'Active', created_at: new Date().toISOString() },
  { id: 'tech-2', name: 'Ruwan Dissayake', specialization: 'Chainsaw & Generator Expert', phone: '0719876543', status: 'Active', created_at: new Date().toISOString() },
  { id: 'tech-3', name: 'Kavinda Perera', specialization: 'General Power Tools Tech', phone: '0755554433', status: 'Active', created_at: new Date().toISOString() },
];

const INITIAL_PARTS: Part[] = [
  {
    id: 'part-1',
    part_name: 'Chainsaw Spark Plug (L7T)',
    category: 'Chainsaws',
    vendor_name: 'Husqvarna Spares LK',
    cost_price: 400,
    margin_percent: 50,
    retail_price: 600,
    stock_quantity: 25,
    min_stock_alert: 5,
    created_at: new Date().toISOString(),
  },
  {
    id: 'part-2',
    part_name: 'Brush Cutter Carburetor 33cc',
    category: 'Brush Cutters',
    vendor_name: 'Stihl Importers',
    cost_price: 2500,
    margin_percent: 30,
    retail_price: 3250,
    stock_quantity: 8,
    min_stock_alert: 3,
    created_at: new Date().toISOString(),
  },
];

const INITIAL_JOBS: JobCard[] = [
  {
    id: 'job-1',
    job_no: 'JOB-1001',
    customer_name: 'Kamal Perera',
    phone_number: '0771234567',
    machine_category: 'Chainsaws',
    brand_model: 'Stihl MS180',
    serial_number: 'SN-998821',
    reported_fault: 'Engine starting issue & hard pull',
    status: 'In Progress',
    labor_charge: 1500,
    advance_deposit: 500,
    total_amount: 2100,
    assigned_technician_name: 'Saman Kumara',
    parts: [],
    created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
  },
];

let cachedClient: SupabaseClient | null = null;

// In-Memory Ultra-Fast Caches for 0ms latency and zero JSON parsing overhead during renders
let _jobsCache: JobCard[] | null = null;
let _invoicesCache: Invoice[] | null = null;
let _partsCache: Part[] | null = null;
let _customersCache: Customer[] | null = null;
let _profileCache: BusinessProfile | null = null;
let _techniciansCache: Technician[] | null = null;

// Pending cloud upsert maps so background polls NEVER wipe out newly created/edited records
const PENDING_JOBS_KEY = 'fixmaster_pending_jobs';
const _pendingJobUpserts = new Map<string, JobCard>();
const _pendingPartUpserts = new Map<string, Part>();
let _lastCloudSyncError: string | null = null;
let _pendingLoaded = false;

function ensurePendingJobsLoaded() {
  if (_pendingLoaded || typeof window === 'undefined') return;
  _pendingLoaded = true;
  try {
    const raw = localStorage.getItem(PENDING_JOBS_KEY);
    if (raw) {
      const arr: JobCard[] = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const j of arr) {
          if (j?.job_no) _pendingJobUpserts.set(j.job_no, j);
        }
      }
    }
  } catch {
    // ignore corrupt pending cache
  }
}

function persistPendingJobs() {
  if (typeof window === 'undefined') return;
  try {
    const arr = Array.from(_pendingJobUpserts.values());
    if (arr.length === 0) {
      localStorage.removeItem(PENDING_JOBS_KEY);
    } else {
      localStorage.setItem(PENDING_JOBS_KEY, JSON.stringify(arr));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getLastCloudSyncError(): string | null {
  return _lastCloudSyncError;
}

export function getPendingJobsCount(): number {
  ensurePendingJobsLoaded();
  return _pendingJobUpserts.size;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id?: string): boolean {
  return !!id && UUID_REGEX.test(id);
}

// Always returns the 100% working Supabase client instance
export function getSupabaseClient() {
  if (!cachedClient) {
    cachedClient = createClient(HARDCODED_SUPABASE_URL, HARDCODED_SUPABASE_KEY, {
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  }
  return cachedClient;
}

/**
 * Subscribe to instant Supabase Realtime changes across Mobile & PC.
 * Returns an unsubscribe cleanup function.
 */
export function subscribeToCloudSync(
  table: 'job_cards' | 'parts' | 'invoices',
  onChange: () => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const supabase = getSupabaseClient();
  const channelName = `fixmaster-sync-${table}-${Math.random().toString(36).slice(2, 8)}`;
  const channel = supabase
    .channel(channelName)
    .on('postgres_changes', { event: '*', schema: 'public', table }, () => {
      onChange();
    })
    .subscribe();

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {
      // ignore cleanup errors
    }
  };
}

// Technicians Storage Helpers
export function getStoredTechnicians(): Technician[] {
  if (_techniciansCache) return _techniciansCache;
  if (typeof window === 'undefined') return INITIAL_TECHNICIANS;
  const data = localStorage.getItem('fixmaster_technicians');
  if (!data) {
    localStorage.setItem('fixmaster_technicians', JSON.stringify(INITIAL_TECHNICIANS));
    _techniciansCache = INITIAL_TECHNICIANS;
    return INITIAL_TECHNICIANS;
  }
  try {
    _techniciansCache = JSON.parse(data);
    return _techniciansCache!;
  } catch {
    _techniciansCache = INITIAL_TECHNICIANS;
    return INITIAL_TECHNICIANS;
  }
}

export function saveStoredTechnicians(technicians: Technician[]) {
  _techniciansCache = technicians;
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_technicians', JSON.stringify(technicians));
  }
}

export function deleteStoredTechnician(techId: string) {
  const techs = getStoredTechnicians();
  const updated = techs.filter((t) => t.id !== techId);
  saveStoredTechnicians(updated);
}

// LocalStorage Persistence Helpers
export function getStoredParts(): Part[] {
  if (_partsCache) return _partsCache;
  if (typeof window === 'undefined') return INITIAL_PARTS;
  const data = localStorage.getItem('fixmaster_parts');
  if (!data) {
    localStorage.setItem('fixmaster_parts', JSON.stringify(INITIAL_PARTS));
    _partsCache = INITIAL_PARTS;
    return INITIAL_PARTS;
  }
  try {
    _partsCache = JSON.parse(data);
    return _partsCache!;
  } catch {
    _partsCache = INITIAL_PARTS;
    return INITIAL_PARTS;
  }
}

async function upsertPartToSupabase(p: Part): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  const payload = {
    part_name: p.part_name,
    category: p.category,
    vendor_name: p.vendor_name || '',
    cost_price: Number(p.cost_price) || 0,
    margin_percent: Number(p.margin_percent) || 0,
    retail_price: Number(p.retail_price) || 0,
    stock_quantity: Number(p.stock_quantity) || 0,
    min_stock_alert: Number(p.min_stock_alert) || 0,
  };

  try {
    if (isValidUuid(p.id)) {
      const { error } = await supabase.from('parts').upsert({ id: p.id, ...payload }, { onConflict: 'id' });
      if (error) {
        console.error('Supabase part upsert error:', error.message);
        return false;
      }
      return true;
    }

    // Match by part_name to avoid creating duplicate rows when editing local-id parts
    const { data: existing } = await supabase
      .from('parts')
      .select('id')
      .eq('part_name', p.part_name)
      .limit(1);

    if (existing && existing.length > 0) {
      const { error } = await supabase.from('parts').update(payload).eq('id', existing[0].id);
      if (error) {
        console.error('Supabase part update error:', error.message);
        return false;
      }
      return true;
    }

    const { error } = await supabase.from('parts').insert(payload);
    if (error) {
      console.error('Supabase part insert error:', error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.error('Supabase part sync exception:', e);
    return false;
  }
}

export function saveStoredParts(parts: Part[]) {
  const prevParts = _partsCache || [];
  const prevByKey = new Map<string, string>();
  for (const pp of prevParts) {
    prevByKey.set(pp.id || pp.part_name, JSON.stringify(pp));
  }

  _partsCache = parts;
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_parts', JSON.stringify(parts));
  }

  // Only sync new or modified parts to Supabase (prevents flooding & duplicate rows)
  const changedParts = parts.filter((p) => {
    const key = p.id || p.part_name;
    return prevByKey.get(key) !== JSON.stringify(p);
  });

  for (const p of changedParts) {
    _pendingPartUpserts.set(p.part_name.trim().toLowerCase(), p);
  }

  (async () => {
    for (const p of changedParts) {
      const ok = await upsertPartToSupabase(p);
      if (ok) {
        _pendingPartUpserts.delete(p.part_name.trim().toLowerCase());
      }
    }
  })();
}

export async function deleteStoredPart(partId: string, partName?: string) {
  const parts = getStoredParts();
  const updated = parts.filter((p) => p.id !== partId && (!partName || p.part_name !== partName));
  _partsCache = updated;
  if (partName) {
    _pendingPartUpserts.delete(partName.trim().toLowerCase());
  }
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_parts', JSON.stringify(updated));
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      if (isValidUuid(partId)) {
        await supabase.from('parts').delete().eq('id', partId);
      } else if (partName) {
        await supabase.from('parts').delete().eq('part_name', partName);
      }
    } catch (e) {
      console.error('Failed to delete part from Supabase:', e);
    }
  }
}

export async function fetchPartsFromSupabaseCloud(): Promise<Part[]> {
  const supabase = getSupabaseClient();
  try {
    const { data, error } = await supabase.from('parts').select('*').order('created_at', { ascending: false });
    if (error) {
      console.error('Supabase parts query error:', error.message);
      return getStoredParts();
    }
    if (!data) {
      return getStoredParts();
    }

    const cloudParts: Part[] = data.map((row: any) => ({
      id: row.id,
      part_name: row.part_name,
      category: row.category || 'General / Multi-use Equipment',
      vendor_name: row.vendor_name || '',
      cost_price: Number(row.cost_price) || 0,
      margin_percent: Number(row.margin_percent) || 0,
      retail_price: Number(row.retail_price) || 0,
      stock_quantity: Number(row.stock_quantity) || 0,
      min_stock_alert: Number(row.min_stock_alert) || 2,
      created_at: row.created_at,
    }));

    // Merge any in-flight pending local parts so polling never wipes out a just-added item
    const mergedMap = new Map<string, Part>();
    for (const cp of cloudParts) {
      mergedMap.set(cp.part_name.trim().toLowerCase(), cp);
    }
    for (const [key, pending] of _pendingPartUpserts.entries()) {
      mergedMap.set(key, pending);
      // Retry flushing pending part quietly
      upsertPartToSupabase(pending).then((ok) => {
        if (ok) _pendingPartUpserts.delete(key);
      });
    }

    const merged = Array.from(mergedMap.values());
    if (merged.length > 0 || cloudParts.length === 0) {
      _partsCache = merged.length > 0 ? merged : getStoredParts();
      if (typeof window !== 'undefined' && merged.length > 0) {
        localStorage.setItem('fixmaster_parts', JSON.stringify(merged));
      }
      return _partsCache;
    }
    return getStoredParts();
  } catch (e) {
    console.error('Failed to fetch parts from Supabase:', e);
    return getStoredParts();
  }
}

export function getStoredJobs(): JobCard[] {
  if (_jobsCache) return _jobsCache;
  if (typeof window === 'undefined') return INITIAL_JOBS;
  const data = localStorage.getItem('fixmaster_jobs');
  if (!data) {
    localStorage.setItem('fixmaster_jobs', JSON.stringify(INITIAL_JOBS));
    _jobsCache = INITIAL_JOBS;
    return INITIAL_JOBS;
  }
  try {
    const parsed: JobCard[] = JSON.parse(data);
    _jobsCache = parsed.filter(j => j.job_no !== 'SYS-CONFIG-PROFILE');
    return _jobsCache;
  } catch {
    _jobsCache = INITIAL_JOBS;
    return INITIAL_JOBS;
  }
}

export function generateNextJobNo(existingJobs?: JobCard[]): string {
  const stored = getStoredJobs();
  const allJobs = existingJobs && existingJobs.length > 0 ? [...existingJobs, ...stored] : stored;
  let maxNum = 1000;
  for (const j of allJobs) {
    if (j.job_no && j.job_no !== 'SYS-CONFIG-PROFILE') {
      const match = j.job_no.match(/JOB-(\d+)/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
  }
  return `JOB-${maxNum + 1}`;
}

export function generateNextInvoiceNo(existingInvoices?: Invoice[]): string {
  const stored = getStoredInvoices();
  const allInvoices = existingInvoices && existingInvoices.length > 0 ? [...existingInvoices, ...stored] : stored;
  let maxNum = 1000;
  for (const inv of allInvoices) {
    if (inv.invoice_no) {
      const match = inv.invoice_no.match(/INV-(\d+)/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
  }
  return `INV-${maxNum + 1}`;
}

// Auto-creates an Invoice when a job status is updated to 'Delivered' / Paid
export async function ensureInvoiceForDeliveredJob(job: JobCard) {
  if (job.status !== 'Delivered') return;

  // Respect sales reset timestamp to prevent old delivered jobs from re-creating invoices
  if (typeof window !== 'undefined') {
    const resetTs = localStorage.getItem('fixmaster_sales_reset_timestamp');
    if (resetTs) {
      const resetTime = parseInt(resetTs, 10);
      const jobTime = new Date(job.updated_at || job.created_at).getTime();
      if (jobTime < resetTime) {
        return;
      }
    }
  }

  const existingInvoices = getStoredInvoices();
  const alreadyHasInvoice = existingInvoices.some((inv) => {
    if (inv.job_card_id === job.id) return true;
    if (inv.is_consolidated && inv.job_cards && inv.job_cards.some((j) => j.id === job.id || j.job_no === job.job_no)) {
      return true;
    }
    if (job.job_no && inv.invoice_no.endsWith(job.job_no.replace('JOB-', ''))) return true;
    return false;
  });

  if (!alreadyHasInvoice) {
    const partsTotal = job.parts ? job.parts.reduce((a, b) => a + b.total_price, 0) : 0;
    const subtotal = partsTotal + (job.labor_charge || 0);
    const advanceDeposit = job.advance_deposit || 0;
    const netPayable = Math.max(0, subtotal - advanceDeposit);
    const nextInvNo = generateNextInvoiceNo(existingInvoices);

    const newInvoice: Invoice = {
      id: 'inv-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      invoice_no: nextInvNo,
      job_card_id: job.id,
      customer_name: job.customer_name,
      phone_number: job.phone_number,
      subtotal,
      discount: 0,
      net_payable: netPayable,
      payment_method: 'Cash',
      status: 'Paid',
      created_at: new Date().toISOString(),
      job_card: job,
    };

    await saveStoredInvoices([newInvoice, ...existingInvoices]);
  }
}

export async function clearAllSalesHistory() {
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_invoices', JSON.stringify([]));
    localStorage.setItem('fixmaster_sales_reset_timestamp', Date.now().toString());
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase.from('invoices').delete().neq('invoice_no', 'SYS-KEEP-NONE');
    } catch (e) {
      console.error('Failed to clear invoices in Supabase:', e);
    }
  }
}

async function upsertJobToSupabase(j: JobCard): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  const payload = {
    job_no: j.job_no,
    customer_name: j.customer_name,
    phone_number: j.phone_number,
    machine_category: j.machine_category,
    brand_model: j.brand_model,
    serial_number: j.serial_number || null,
    reported_fault: j.reported_fault,
    status: j.status,
    labor_charge: Number(j.labor_charge) || 0,
    advance_deposit: Number(j.advance_deposit) || 0,
    total_amount: Number(j.total_amount) || 0,
    assigned_technician_name: j.assigned_technician_name || null,
    has_external_parts: Boolean(j.has_external_parts),
    ext_shop_name: j.ext_shop_name || null,
    ext_part_name: j.ext_part_name || null,
    ext_cost_price: Number(j.ext_cost_price) || 0,
    ext_selling_price: Number(j.ext_selling_price) || 0,
    external_parts_note: JSON.stringify(j.parts || []),
    created_at: j.created_at,
    updated_at: j.updated_at || new Date().toISOString(),
  };

  try {
    const { error } = await supabase.from('job_cards').upsert(payload, { onConflict: 'job_no' });
    if (!error) {
      _lastCloudSyncError = null;
      return true;
    }

    // Fallback: if job_no lacks a UNIQUE constraint for upsert, do manual select -> update/insert
    console.warn(`Upsert fallback for ${j.job_no}:`, error.message);
    const { data: existing, error: selErr } = await supabase
      .from('job_cards')
      .select('id')
      .eq('job_no', j.job_no)
      .limit(1);

    if (selErr) {
      _lastCloudSyncError = `${j.job_no}: ${selErr.message}`;
      console.error(`Supabase job select error (${j.job_no}):`, selErr.message);
      return false;
    }

    if (existing && existing.length > 0) {
      const { error: updErr } = await supabase
        .from('job_cards')
        .update(payload)
        .eq('id', existing[0].id);
      if (updErr) {
        _lastCloudSyncError = `${j.job_no}: ${updErr.message}`;
        console.error(`Supabase job update error (${j.job_no}):`, updErr.message);
        return false;
      }
      _lastCloudSyncError = null;
      return true;
    }

    const { error: insErr } = await supabase.from('job_cards').insert(payload);
    if (insErr) {
      _lastCloudSyncError = `${j.job_no}: ${insErr.message}`;
      console.error(`Supabase job insert error (${j.job_no}):`, insErr.message);
      return false;
    }
    _lastCloudSyncError = null;
    return true;
  } catch (e: any) {
    _lastCloudSyncError = `${j.job_no}: ${e?.message || 'Network error'}`;
    console.error(`Background Supabase upsert exception (${j.job_no}):`, e);
    return false;
  }
}

export async function forcePushAndSyncJobs(): Promise<{ jobs: JobCard[]; pushedCount: number; error: string | null }> {
  ensurePendingJobsLoaded();
  const localJobs = getStoredJobs();
  const supabase = getSupabaseClient();
  let pushedCount = 0;

  try {
    const { data: cloudRows, error: fetchErr } = await supabase
      .from('job_cards')
      .select('job_no');

    if (fetchErr) {
      _lastCloudSyncError = fetchErr.message;
      return { jobs: localJobs, pushedCount: 0, error: fetchErr.message };
    }

    const cloudJobNos = new Set((cloudRows || []).map((r: any) => r.job_no));
    // Push any local job missing from cloud OR currently pending
    const missingOrPending = localJobs.filter(
      (j) => j.job_no !== 'SYS-CONFIG-PROFILE' && (!cloudJobNos.has(j.job_no) || _pendingJobUpserts.has(j.job_no))
    );

    for (const j of missingOrPending) {
      const ok = await upsertJobToSupabase(j);
      if (ok) {
        pushedCount++;
        _pendingJobUpserts.delete(j.job_no);
      }
    }
    persistPendingJobs();

    const freshJobs = await fetchJobsFromSupabaseCloud();
    return { jobs: freshJobs, pushedCount, error: _lastCloudSyncError };
  } catch (e: any) {
    const msg = e?.message || 'Network error during sync';
    _lastCloudSyncError = msg;
    return { jobs: localJobs, pushedCount, error: msg };
  }
}

export async function saveStoredJobs(jobs: JobCard[]) {
  ensurePendingJobsLoaded();
  const cleanJobs = jobs.filter(j => j.job_no !== 'SYS-CONFIG-PROFILE');
  const prevJobs = _jobsCache || [];
  const prevMap = new Map<string, string>();
  for (const pj of prevJobs) {
    prevMap.set(pj.job_no, JSON.stringify(pj));
  }

  _jobsCache = cleanJobs;
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_jobs', JSON.stringify(cleanJobs));
  }

  // Only upsert new or modified jobs so saving 1 job sends 1 fast request instead of flooding Supabase!
  const changedJobs = cleanJobs.filter((j) => prevMap.get(j.job_no) !== JSON.stringify(j));
  const jobsToSync = changedJobs.length > 0 ? changedJobs : cleanJobs;

  for (const j of jobsToSync) {
    _pendingJobUpserts.set(j.job_no, j);
  }
  persistPendingJobs();

  // Non-blocking background sync so UI stays instant, while persisted _pendingJobUpserts prevents polls from overwriting it!
  (async () => {
    for (const j of jobsToSync) {
      if (j.status === 'Delivered') {
        await ensureInvoiceForDeliveredJob(j);
      }
    }

    const syncResults = await Promise.all(
      jobsToSync.map(async (j) => {
        const ok = await upsertJobToSupabase(j);
        return { jobNo: j.job_no, ok };
      })
    );

    for (const r of syncResults) {
      if (r.ok) {
        _pendingJobUpserts.delete(r.jobNo);
      }
    }
    persistPendingJobs();

    // Auto-save/update customer records in database for changed jobs only
    for (const j of jobsToSync) {
      if (j.customer_name && j.phone_number) {
        saveOrUpdateCustomer({
          customer_name: j.customer_name,
          phone_number: j.phone_number,
          machine_category: j.machine_category,
          brand_model: j.brand_model,
        });
      }
    }
  })();
}

// Helper to calculate simple string hash
// Helper to normalize phone numbers for strict deduplication
export function normalizePhone(phone: string): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('94') && digits.length === 11) {
    return '0' + digits.slice(2);
  }
  return digits;
}

export function normalizeCustomerName(name: string): string {
  return name ? name.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

// Helper to calculate simple string hash
function stringHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function getStoredCustomers(): Customer[] {
  let stored: Customer[] = [];
  if (typeof window !== 'undefined') {
    const data = localStorage.getItem('fixmaster_customers');
    if (data) {
      try {
        stored = JSON.parse(data);
      } catch (e) {
        console.error('Failed to parse stored customers:', e);
      }
    }
  }

  const jobs = getStoredJobs();
  const list: Customer[] = [];

  const findCustomerIndex = (name: string, phone: string) => {
    const normP = normalizePhone(phone);
    const normN = normalizeCustomerName(name);
    return list.findIndex((c) => {
      const matchP = normP && normalizePhone(c.phone_number) === normP;
      const matchN = normN && normalizeCustomerName(c.customer_name) === normN;
      return matchP || matchN;
    });
  };

  // Populate from stored customers
  for (const c of stored) {
    if (c.customer_name && c.phone_number) {
      const idx = findCustomerIndex(c.customer_name, c.phone_number);
      if (idx >= 0) {
        // Merge duplicate
        list[idx] = {
          ...list[idx],
          visit_count: Math.max(list[idx].visit_count || 1, c.visit_count || 1),
          last_visit: c.last_visit && c.last_visit > (list[idx].last_visit || '') ? c.last_visit : list[idx].last_visit,
        };
      } else {
        list.push(c);
      }
    }
  }

  // Aggregate from jobs
  for (const j of jobs) {
    if (j.customer_name && j.phone_number) {
      const idx = findCustomerIndex(j.customer_name, j.phone_number);
      if (idx >= 0) {
        const existing = list[idx];
        existing.visit_count = (existing.visit_count || 1) + 1;
        if (j.created_at && j.created_at > (existing.last_visit || '')) {
          existing.last_visit = j.created_at;
          existing.machine_category = j.machine_category || existing.machine_category;
          existing.brand_model = j.brand_model || existing.brand_model;
        }
      } else {
        const key = `${normalizeCustomerName(j.customer_name)}_${normalizePhone(j.phone_number)}`;
        list.push({
          id: 'cust-' + stringHash(key),
          customer_name: j.customer_name.trim(),
          phone_number: j.phone_number.trim(),
          machine_category: j.machine_category,
          brand_model: j.brand_model,
          visit_count: 1,
          last_visit: j.created_at || new Date().toISOString(),
          created_at: j.created_at || new Date().toISOString(),
        });
      }
    }
  }

  // Persist cleaned deduplicated list back to local storage
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_customers', JSON.stringify(list));
  }

  return list;
}

export async function saveOrUpdateCustomer(data: {
  customer_name: string;
  phone_number: string;
  machine_category?: string;
  brand_model?: string;
}) {
  if (!data.customer_name || !data.phone_number) return;

  const nameClean = data.customer_name.trim();
  const phoneClean = data.phone_number.trim();
  const normP = normalizePhone(phoneClean);
  const normN = normalizeCustomerName(nameClean);

  const currentCustomers = getStoredCustomers();
  const existingIndex = currentCustomers.findIndex((c) => {
    const matchP = normP && normalizePhone(c.phone_number) === normP;
    const matchN = normN && normalizeCustomerName(c.customer_name) === normN;
    return matchP || matchN;
  });

  let updatedList: Customer[] = [];
  let targetCust: Customer;

  if (existingIndex >= 0) {
    const existing = currentCustomers[existingIndex];
    targetCust = {
      ...existing,
      customer_name: nameClean,
      phone_number: phoneClean,
      machine_category: data.machine_category || existing.machine_category,
      brand_model: data.brand_model || existing.brand_model,
      visit_count: (existing.visit_count || 1) + 1,
      last_visit: new Date().toISOString(),
    };
    currentCustomers[existingIndex] = targetCust;
    updatedList = currentCustomers;
  } else {
    targetCust = {
      id: 'cust-' + Date.now(),
      customer_name: nameClean,
      phone_number: phoneClean,
      machine_category: data.machine_category,
      brand_model: data.brand_model,
      visit_count: 1,
      last_visit: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    updatedList = [targetCust, ...currentCustomers];
  }

  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_customers', JSON.stringify(updatedList));
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase.from('customers').upsert(
        {
          customer_name: targetCust.customer_name,
          phone_number: targetCust.phone_number,
          machine_category: targetCust.machine_category,
          brand_model: targetCust.brand_model,
          visit_count: targetCust.visit_count,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'phone_number' }
      );
    } catch (e) {
      console.error('Supabase customer upsert error:', e);
    }
  }
}

export async function deleteStoredJob(jobId: string, jobNo: string) {
  const jobs = getStoredJobs();
  const updated = jobs.filter(j => j.id !== jobId && j.job_no !== jobNo);
  _jobsCache = updated;
  _pendingJobUpserts.delete(jobNo);
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_jobs', JSON.stringify(updated));
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    const { error } = await supabase.from('job_cards').delete().eq('job_no', jobNo);
    if (error) {
      console.error('Failed to delete job from Supabase:', error.message);
    }
  }
}

export async function fetchJobsFromSupabaseCloud(): Promise<JobCard[]> {
  const supabase = getSupabaseClient();

  try {
    const { data, error } = await supabase.from('job_cards').select('*').order('created_at', { ascending: false });
    if (error) {
      console.error('Supabase query error:', error.message);
      return getStoredJobs();
    }
    if (!data || data.length === 0) {
      return getStoredJobs();
    }

    const cloudJobs: JobCard[] = data
      .filter((row: any) => row.job_no !== 'SYS-CONFIG-PROFILE')
      .map((row: any) => {
        let partsList: JobPart[] = [];

        if (row.external_parts_note) {
          try {
            const parsed = JSON.parse(row.external_parts_note);
            if (Array.isArray(parsed)) {
              partsList = parsed;
            }
          } catch (e) {}
        }

        // Fallback: If parts array is empty but ext_part_name is set, construct the outside shop part automatically!
        if (partsList.length === 0 && row.ext_part_name) {
          const sellingNum = Number(row.ext_selling_price) || Number(row.ext_cost_price) || 0;
          const costNum = Number(row.ext_cost_price) || 0;
          const marginNum = costNum > 0 ? Math.round(((sellingNum - costNum) / costNum) * 100) : 0;
          partsList.push({
            id: 'jp-ext-cloud-' + row.id,
            job_card_id: row.id,
            part_id: 'ext-part-' + row.id,
            part_name: `${row.ext_part_name} (Outside Shop)`,
            quantity: 1,
            unit_price: sellingNum,
            total_price: sellingNum,
            cost_price: costNum,
            margin_percent: marginNum,
            is_external: true,
            vendor_name: row.ext_shop_name || 'Outside Shop',
            warranty_days: 30,
          });
        }

        return {
          id: row.id,
          job_no: row.job_no,
          customer_name: row.customer_name,
          phone_number: row.phone_number,
          machine_category: row.machine_category,
          brand_model: row.brand_model,
          serial_number: row.serial_number || '',
          reported_fault: row.reported_fault,
          status: row.status,
          labor_charge: Number(row.labor_charge) || 0,
          advance_deposit: Number(row.advance_deposit) || 0,
          total_amount: Number(row.total_amount) || 0,
          assigned_technician_name: row.assigned_technician_name || 'Saman Kumara',
          has_external_parts: row.has_external_parts,
          ext_shop_name: row.ext_shop_name,
          ext_part_name: row.ext_part_name,
          ext_cost_price: Number(row.ext_cost_price) || 0,
          ext_selling_price: Number(row.ext_selling_price) || 0,
          parts: partsList,
          created_at: row.created_at,
          updated_at: row.updated_at,
        };
      });

    // Preserve any in-flight pending local jobs (persisted across reloads!) so a poll NEVER wipes out a just-added/edited job!
    ensurePendingJobsLoaded();
    const mergedMap = new Map<string, JobCard>();
    for (const cj of cloudJobs) {
      mergedMap.set(cj.job_no, cj);
    }
    for (const [jobNo, pendingJob] of _pendingJobUpserts.entries()) {
      mergedMap.set(jobNo, pendingJob);
      // Quietly retry flushing pending job to Supabase
      upsertJobToSupabase(pendingJob).then((ok) => {
        if (ok) {
          _pendingJobUpserts.delete(jobNo);
          persistPendingJobs();
        }
      });
    }

    const mergedJobs = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    _jobsCache = mergedJobs;
    if (typeof window !== 'undefined') {
      localStorage.setItem('fixmaster_jobs', JSON.stringify(mergedJobs));
    }
    return mergedJobs;
  } catch (e) {
    console.error('Failed to fetch from Supabase:', e);
    return getStoredJobs();
  }
}

export function getStoredInvoices(): Invoice[] {
  if (_invoicesCache) return _invoicesCache;
  if (typeof window === 'undefined') return [];
  const data = localStorage.getItem('fixmaster_invoices');
  if (!data) return [];
  try {
    _invoicesCache = JSON.parse(data);
    return _invoicesCache!;
  } catch {
    return [];
  }
}

export async function saveStoredInvoices(invoices: Invoice[]) {
  _invoicesCache = invoices;
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_invoices', JSON.stringify(invoices));
  }
  (async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      const promises = invoices.map((inv) =>
        supabase.from('invoices').upsert(
          {
            invoice_no: inv.invoice_no,
            customer_name: inv.customer_name,
            phone_number: inv.phone_number,
            subtotal: inv.subtotal,
            discount: inv.discount,
            net_payable: inv.net_payable,
            payment_method: inv.payment_method,
            status: inv.status,
            created_at: inv.created_at,
          },
          { onConflict: 'invoice_no' }
        )
      );
      try {
        await Promise.all(promises);
      } catch (e) {
        console.error('Failed to upsert invoice to Supabase:', e);
      }
    }
  })();
}

export async function deleteStoredInvoice(invoiceId: string, invoiceNo: string) {
  const invoices = getStoredInvoices();
  const updated = invoices.filter(i => i.id !== invoiceId && i.invoice_no !== invoiceNo);
  _invoicesCache = updated;
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_invoices', JSON.stringify(updated));
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    await supabase.from('invoices').delete().eq('invoice_no', invoiceNo);
  }
}

export async function returnFullInvoiceToPOS(invoice: Invoice) {
  const allJobs = getStoredJobs();
  let targetJobIds: string[] = [];

  if (invoice.is_consolidated && invoice.job_cards && invoice.job_cards.length > 0) {
    targetJobIds = invoice.job_cards.map((j) => j.id);
  } else if (invoice.job_card_id) {
    targetJobIds = [invoice.job_card_id];
  } else {
    const matchedJobs = allJobs.filter((j) => j.customer_name === invoice.customer_name && j.status === 'Delivered');
    targetJobIds = matchedJobs.map((j) => j.id);
  }

  if (targetJobIds.length > 0) {
    const updatedJobs = allJobs.map((j) => {
      if (targetJobIds.includes(j.id) || (j.customer_name === invoice.customer_name && j.status === 'Delivered')) {
        return {
          ...j,
          status: 'Completed' as const,
          updated_at: new Date().toISOString(),
        };
      }
      return j;
    });
    await saveStoredJobs(updatedJobs);
  }

  await deleteStoredInvoice(invoice.id, invoice.invoice_no);
}

export async function fetchInvoicesFromSupabaseCloud(): Promise<Invoice[]> {
  const supabase = getSupabaseClient();

  try {
    const { data, error } = await supabase.from('invoices').select('*').order('created_at', { ascending: false });
    if (error) {
      console.error('Supabase invoices query error:', error.message);
      return getStoredInvoices();
    }

    const allJobs = getStoredJobs();
    const localInvoices = getStoredInvoices();

    const cloudInvoices: Invoice[] = (data || []).map((row: any) => {
      const localMatch = localInvoices.find((li) => li.invoice_no === row.invoice_no);
      const matchedJob = allJobs.find(
        (j) => (row.job_card_id && j.id === row.job_card_id) || j.customer_name === row.customer_name
      );

      return {
        id: row.id || 'inv-' + Date.now(),
        invoice_no: row.invoice_no,
        job_card_id: row.job_card_id || matchedJob?.id || '',
        customer_name: row.customer_name,
        phone_number: row.phone_number,
        subtotal: Number(row.subtotal) || 0,
        discount: Number(row.discount) || 0,
        net_payable: Number(row.net_payable) || 0,
        payment_method: row.payment_method || 'Cash',
        status: row.status || 'Paid',
        created_at: row.created_at,
        job_card: matchedJob,
        job_cards: localMatch?.job_cards,
        is_consolidated: localMatch?.is_consolidated,
      };
    });

    _invoicesCache = cloudInvoices;
    if (typeof window !== 'undefined') {
      localStorage.setItem('fixmaster_invoices', JSON.stringify(cloudInvoices));
    }
    return cloudInvoices;
  } catch (e) {
    console.error('Failed to fetch invoices from Supabase:', e);
    return getStoredInvoices();
  }
}

export function getStoredProfile(): BusinessProfile {
  if (typeof window === 'undefined') return INITIAL_BUSINESS_PROFILE;
  const data = localStorage.getItem('fixmaster_profile');
  if (!data) {
    localStorage.setItem('fixmaster_profile', JSON.stringify(INITIAL_BUSINESS_PROFILE));
    return INITIAL_BUSINESS_PROFILE;
  }
  try {
    const parsed = JSON.parse(data);
    return {
      ...INITIAL_BUSINESS_PROFILE,
      ...parsed,
    };
  } catch {
    return INITIAL_BUSINESS_PROFILE;
  }
}

export async function saveStoredProfile(profile: BusinessProfile) {
  if (typeof window !== 'undefined') {
    localStorage.setItem('fixmaster_profile', JSON.stringify(profile));
  }
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase.from('job_cards').upsert({
        job_no: 'SYS-CONFIG-PROFILE',
        customer_name: profile.shop_name,
        phone_number: profile.phone,
        machine_category: profile.currency,
        brand_model: profile.address,
        reported_fault: profile.email,
        status: 'Completed',
        labor_charge: profile.default_margin,
        advance_deposit: 0,
        total_amount: 0,
        ext_shop_name: profile.invoice_prefix,
        ext_part_name: profile.job_prefix,
        external_parts_note: JSON.stringify({
          receipt_footer_note: profile.receipt_footer_note || '*** THANK YOU FOR YOUR BUSINESS ***',
          receipt_terms: profile.receipt_terms || '30-day warranty applies to replaced parts with this original receipt.'
        }),
        updated_at: new Date().toISOString()
      }, { onConflict: 'job_no' });
    } catch (e) {
      console.error('Failed to upsert business profile to Supabase:', e);
    }
  }
}

export async function fetchProfileFromSupabaseCloud(): Promise<BusinessProfile> {
  const supabase = getSupabaseClient();

  try {
    const { data, error } = await supabase
      .from('job_cards')
      .select('*')
      .eq('job_no', 'SYS-CONFIG-PROFILE');

    if (error || !data || data.length === 0) {
      return getStoredProfile();
    }

    const row = data[0];
    let extraNotes: any = {};
    if (row.external_parts_note) {
      try {
        extraNotes = JSON.parse(row.external_parts_note);
      } catch (e) {}
    }

    const cloudProfile: BusinessProfile = {
      shop_name: row.customer_name || INITIAL_BUSINESS_PROFILE.shop_name,
      address: row.brand_model || INITIAL_BUSINESS_PROFILE.address,
      phone: row.phone_number || INITIAL_BUSINESS_PROFILE.phone,
      email: row.reported_fault || INITIAL_BUSINESS_PROFILE.email,
      currency: row.machine_category || INITIAL_BUSINESS_PROFILE.currency,
      invoice_prefix: row.ext_shop_name || INITIAL_BUSINESS_PROFILE.invoice_prefix,
      job_prefix: row.ext_part_name || INITIAL_BUSINESS_PROFILE.job_prefix,
      default_margin: Number(row.labor_charge) || 30,
      receipt_footer_note: extraNotes.receipt_footer_note || INITIAL_BUSINESS_PROFILE.receipt_footer_note,
      receipt_terms: extraNotes.receipt_terms || INITIAL_BUSINESS_PROFILE.receipt_terms,
    };

    if (typeof window !== 'undefined') {
      localStorage.setItem('fixmaster_profile', JSON.stringify(cloudProfile));
    }
    return cloudProfile;
  } catch (e) {
    console.error('Failed to fetch profile from Supabase:', e);
    return getStoredProfile();
  }
}
