'use client';

import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera,
  Upload,
  Scan,
  Sparkles,
  Loader2,
  X,
  Check,
  Plus,
  Trash2,
  Wrench,
  Package,
  ZoomIn,
  ZoomOut,
  RotateCw,
  KeyRound,
  Save,
  Copy,
  CheckSquare,
  Square,
  AlertCircle,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import {
  EQUIPMENT_CATEGORIES,
  JobCard,
  JobStatus,
  Part,
} from '@/lib/types';
import {
  getStoredJobs,
  saveStoredJobs,
  generateNextJobNo,
  getStoredParts,
  saveStoredParts,
  getStoredProfile,
} from '@/lib/supabase';
import { scanImageDirectlyWithGemini } from '@/lib/geminiScan';

export type ScanMode = 'jobs' | 'inventory';

interface DraftJobPart {
  id: string;
  part_name: string;
  quantity: number;
  unit_price: number;
  is_external?: boolean;
}

interface DraftJobItem {
  _id: string;
  selected: boolean;
  customer_name: string;
  phone_number: string;
  machine_category: string;
  brand_model: string;
  serial_number: string;
  reported_fault: string;
  status: JobStatus;
  labor_charge: number;
  advance_deposit: number;
  assigned_technician_name: string;
  parts: DraftJobPart[];
}

interface DraftInventoryItem {
  _id: string;
  selected: boolean;
  part_name: string;
  category: string;
  vendor_name: string;
  cost_price: number;
  margin_percent: number;
  retail_price: number;
  stock_quantity: number;
  min_stock_alert: number;
}

interface HandwrittenScannerProps {
  initialMode?: ScanMode;
  isModal?: boolean;
  isOpen?: boolean;
  onClose?: () => void;
  onSaved?: (mode: ScanMode, count: number) => void;
}

const GEMINI_STORAGE_KEY = 'fixmaster_gemini_api_key';

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

function createBlankJob(): DraftJobItem {
  return {
    _id: uid('djob'),
    selected: true,
    customer_name: '',
    phone_number: '',
    machine_category: 'General / Multi-use Equipment',
    brand_model: '',
    serial_number: '',
    reported_fault: '',
    status: 'Pending',
    labor_charge: 0,
    advance_deposit: 0,
    assigned_technician_name: '',
    parts: [],
  };
}

function createBlankInventoryItem(defaultMargin = 30): DraftInventoryItem {
  return {
    _id: uid('dpart'),
    selected: true,
    part_name: '',
    category: 'General / Multi-use Equipment',
    vendor_name: '',
    cost_price: 0,
    margin_percent: defaultMargin,
    retail_price: 0,
    stock_quantity: 1,
    min_stock_alert: 2,
  };
}

function matchCategory(raw?: string): string {
  if (!raw) return 'General / Multi-use Equipment';
  const lower = raw.toLowerCase();
  const exact = EQUIPMENT_CATEGORIES.find((c) => c.toLowerCase() === lower);
  if (exact) return exact;
  const partial = EQUIPMENT_CATEGORIES.find((c) =>
    c.toLowerCase().includes(lower) || lower.includes(c.toLowerCase().split(' ')[0])
  );
  return partial || 'General / Multi-use Equipment';
}

function compressImageFile(file: File, maxDim = 1600): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve({ dataUrl: reader.result as string, mimeType: file.type || 'image/jpeg' });
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: reader.result as string, mimeType: file.type || 'image/jpeg' });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        resolve({ dataUrl, mimeType: 'image/jpeg' });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export default function HandwrittenScanner({
  initialMode = 'jobs',
  isModal = false,
  isOpen = true,
  onClose,
  onSaved,
}: HandwrittenScannerProps) {
  const [mounted, setMounted] = useState(false);
  const [mode, setMode] = useState<ScanMode>(initialMode);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string>('image/jpeg');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotes, setScanNotes] = useState<string>('');
  const [scanSuccessMsg, setScanSuccessMsg] = useState<string>('');
  const [saveMessage, setSaveMessage] = useState<string>('');

  const [draftJobs, setDraftJobs] = useState<DraftJobItem[]>([]);
  const [draftParts, setDraftParts] = useState<DraftInventoryItem[]>([]);
  const [mergeExistingStock, setMergeExistingStock] = useState(true);
  const [defaultMargin, setDefaultMargin] = useState(30);

  // API key management
  const [geminiKey, setGeminiKey] = useState('');
  const [showKeyPanel, setShowKeyPanel] = useState(false);
  const [keySavedFlash, setKeySavedFlash] = useState(false);

  // Live camera viewfinder
  const [isLiveCameraOpen, setIsLiveCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
    setMode(initialMode);
    if (typeof window !== 'undefined') {
      const savedKey = localStorage.getItem(GEMINI_STORAGE_KEY) || '';
      setGeminiKey(savedKey);
      const prof = getStoredProfile();
      setDefaultMargin(prof.default_margin || 30);
    }
  }, [initialMode]);

  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  if (isModal && (!isOpen || !mounted)) return null;

  const handleSaveGeminiKey = () => {
    if (typeof window !== 'undefined') {
      localStorage.setItem(GEMINI_STORAGE_KEY, geminiKey.trim());
    }
    setKeySavedFlash(true);
    setScanError(null);
    setTimeout(() => {
      setKeySavedFlash(false);
      if (geminiKey.trim()) setShowKeyPanel(false);
    }, 1000);
  };

  const handleImageSelected = async (file: File) => {
    setScanError(null);
    setScanSuccessMsg('');
    setSaveMessage('');
    try {
      const { dataUrl, mimeType } = await compressImageFile(file);
      setImagePreview(dataUrl);
      setImageMimeType(mimeType);
      setZoom(1);
      setRotation(0);
    } catch (err: any) {
      setScanError(err?.message || 'Could not load image.');
    }
  };

  const handleRunAiScan = async (overrideImage?: string, overrideMime?: string) => {
    const img = overrideImage || imagePreview;
    const mime = overrideMime || imageMimeType;
    if (!img) {
      setScanError('Please take or upload a photo of your handwritten sheet first.');
      return;
    }

    setIsScanning(true);
    setScanError(null);
    setScanSuccessMsg('');
    setSaveMessage('');

    try {
      let data: { notes?: string; items: any[]; modelUsed?: string; error?: string; message?: string };

      if (geminiKey.trim()) {
        // Direct Browser -> Google Gemini call (bypasses Vercel serverless timeout, 3x faster!)
        data = await scanImageDirectlyWithGemini(img, mime, mode, geminiKey.trim());
      } else {
        // Fallback to server route when using server-side GEMINI_API_KEY env var
        const res = await fetch('/api/v1/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64: img,
            mimeType: mime,
            scanType: mode,
          }),
        });

        const rawText = await res.text();
        try {
          data = JSON.parse(rawText);
        } catch {
          throw new Error(
            res.status === 504 || rawText.toLowerCase().includes('error occurred')
              ? 'Server timed out. Please paste your free Gemini API key in "Setup AI Key" so scanning runs directly from your phone (much faster!).'
              : rawText.slice(0, 180) || 'Unexpected server response.'
          );
        }

        if (!res.ok) {
          if (data?.error === 'GEMINI_KEY_MISSING' || data?.error === 'INVALID_API_KEY') {
            setShowKeyPanel(true);
          }
          setScanError(data?.message || 'Could not scan handwriting.');
          setIsScanning(false);
          return;
        }
      }

      setScanNotes(data.notes || '');

      if (mode === 'jobs') {
        const mapped: DraftJobItem[] = (data.items || []).map((it: any) => ({
          _id: uid('djob'),
          selected: true,
          customer_name: it.customer_name || '',
          phone_number: String(it.phone_number || ''),
          machine_category: matchCategory(it.machine_category),
          brand_model: it.brand_model || '',
          serial_number: it.serial_number || '',
          reported_fault: it.reported_fault || '',
          status: (['Pending', 'In Progress', 'Completed'].includes(it.status) ? it.status : 'Pending') as JobStatus,
          labor_charge: Number(it.labor_charge) || 0,
          advance_deposit: Number(it.advance_deposit) || 0,
          assigned_technician_name: it.assigned_technician_name || '',
          parts: Array.isArray(it.parts)
            ? it.parts.map((p: any) => ({
                id: uid('dp'),
                part_name: p.part_name || '',
                quantity: Math.max(1, Number(p.quantity) || 1),
                unit_price: Number(p.unit_price) || 0,
                is_external: Boolean(p.is_external),
              }))
            : [],
        }));
        setDraftJobs(mapped.length > 0 ? mapped : [createBlankJob()]);
        setScanSuccessMsg(
          mapped.length > 0
            ? `✓ Scanned ${mapped.length} repair job(s)! Review and edit anything below before saving.`
            : 'No jobs detected automatically — added a blank job card so you can enter it manually.'
        );
      } else {
        const mapped: DraftInventoryItem[] = (data.items || []).map((it: any) => {
          const cost = Number(it.cost_price) || 0;
          const margin = Number(it.margin_percent) || defaultMargin;
          const retail = Number(it.retail_price) || (cost > 0 ? Math.round(cost * (1 + margin / 100)) : 0);
          return {
            _id: uid('dpart'),
            selected: true,
            part_name: it.part_name || '',
            category: matchCategory(it.category),
            vendor_name: it.vendor_name || '',
            cost_price: cost,
            margin_percent: margin,
            retail_price: retail,
            stock_quantity: Math.max(0, Number(it.stock_quantity) || 1),
            min_stock_alert: Math.max(0, Number(it.min_stock_alert) || 2),
          };
        });
        setDraftParts(mapped.length > 0 ? mapped : [createBlankInventoryItem(defaultMargin)]);
        setScanSuccessMsg(
          mapped.length > 0
            ? `✓ Scanned ${mapped.length} inventory item(s)! Review and edit anything below before saving.`
            : 'No inventory items detected automatically — added a blank row so you can enter it manually.'
        );
      }
    } catch (err: any) {
      if (err?.code === 'INVALID_API_KEY') {
        setShowKeyPanel(true);
      }
      setScanError(err?.message || 'Network error while scanning image.');
    } finally {
      setIsScanning(false);
    }
  };

  // Live camera controls
  const startLiveCamera = async () => {
    setScanError(null);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        cameraInputRef.current?.click();
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      mediaStreamRef.current = stream;
      setIsLiveCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(console.error);
        }
      }, 100);
    } catch {
      cameraInputRef.current?.click();
    }
  };

  const stopLiveCamera = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    setIsLiveCameraOpen(false);
  };

  const captureFromLiveCamera = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    const maxDim = 1600;
    let width = video.videoWidth || 1280;
    let height = video.videoHeight || 720;
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      setImagePreview(dataUrl);
      setImageMimeType('image/jpeg');
      setZoom(1);
      setRotation(0);
    }
    stopLiveCamera();
  };

  // Job draft helpers
  const updateDraftJob = (id: string, patch: Partial<DraftJobItem>) => {
    setDraftJobs((prev) => prev.map((j) => (j._id === id ? { ...j, ...patch } : j)));
  };

  const duplicateDraftJob = (item: DraftJobItem) => {
    setDraftJobs((prev) => [
      ...prev,
      {
        ...item,
        _id: uid('djob'),
        parts: item.parts.map((p) => ({ ...p, id: uid('dp') })),
      },
    ]);
  };

  const removeDraftJob = (id: string) => {
    setDraftJobs((prev) => prev.filter((j) => j._id !== id));
  };

  const addPartToDraftJob = (jobId: string) => {
    setDraftJobs((prev) =>
      prev.map((j) =>
        j._id === jobId
          ? {
              ...j,
              parts: [...j.parts, { id: uid('dp'), part_name: '', quantity: 1, unit_price: 0, is_external: false }],
            }
          : j
      )
    );
  };

  const updateDraftJobPart = (jobId: string, partId: string, patch: Partial<DraftJobPart>) => {
    setDraftJobs((prev) =>
      prev.map((j) =>
        j._id === jobId
          ? {
              ...j,
              parts: j.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)),
            }
          : j
      )
    );
  };

  const removeDraftJobPart = (jobId: string, partId: string) => {
    setDraftJobs((prev) =>
      prev.map((j) =>
        j._id === jobId ? { ...j, parts: j.parts.filter((p) => p.id !== partId) } : j
      )
    );
  };

  // Inventory draft helpers
  const updateDraftPart = (id: string, patch: Partial<DraftInventoryItem>) => {
    setDraftParts((prev) =>
      prev.map((p) => {
        if (p._id !== id) return p;
        const next = { ...p, ...patch };
        // Auto-sync retail price when cost or margin changes
        if ('cost_price' in patch || 'margin_percent' in patch) {
          next.retail_price = Math.round(next.cost_price * (1 + (next.margin_percent || 0) / 100));
        } else if ('retail_price' in patch && next.cost_price > 0) {
          next.margin_percent = Math.round(((next.retail_price - next.cost_price) / next.cost_price) * 100);
        }
        return next;
      })
    );
  };

  const removeDraftPart = (id: string) => {
    setDraftParts((prev) => prev.filter((p) => p._id !== id));
  };

  // Save selected items to system
  const handleSaveSelected = async () => {
    setSaveMessage('');
    setScanError(null);

    if (mode === 'jobs') {
      const selected = draftJobs.filter((j) => j.selected);
      if (selected.length === 0) {
        setScanError('Select at least one job card to save.');
        return;
      }

      const existingJobs = getStoredJobs();
      const workingList = [...existingJobs];
      const now = new Date().toISOString();

      const newJobs: JobCard[] = selected.map((d) => {
        const jobNo = generateNextJobNo(workingList);
        const jobId = uid('job');
        const cleanedParts = d.parts
          .filter((p) => p.part_name.trim() !== '')
          .map((p) => {
            const qty = Math.max(1, Number(p.quantity) || 1);
            const unit = Math.max(0, Number(p.unit_price) || 0);
            return {
              id: uid('jp'),
              job_card_id: jobId,
              part_id: '',
              part_name: p.part_name.trim(),
              quantity: qty,
              unit_price: unit,
              total_price: qty * unit,
              is_external: Boolean(p.is_external),
            };
          });

        const partsSum = cleanedParts.reduce((a, b) => a + b.total_price, 0);
        const labor = Math.max(0, Number(d.labor_charge) || 0);
        const deposit = Math.max(0, Number(d.advance_deposit) || 0);

        const job: JobCard = {
          id: jobId,
          job_no: jobNo,
          customer_name: d.customer_name.trim() || 'Walk-in Customer',
          phone_number: d.phone_number.trim() || '',
          machine_category: d.machine_category || 'General / Multi-use Equipment',
          brand_model: d.brand_model.trim() || 'Unspecified',
          serial_number: d.serial_number.trim() || undefined,
          reported_fault: d.reported_fault.trim() || 'Handwritten job entry',
          status: d.status || 'Pending',
          labor_charge: labor,
          advance_deposit: deposit,
          total_amount: Math.max(0, partsSum + labor),
          assigned_technician_name: d.assigned_technician_name.trim() || undefined,
          has_external_parts: cleanedParts.some((p) => p.is_external),
          parts: cleanedParts,
          created_at: now,
          updated_at: now,
        };
        workingList.unshift(job);
        return job;
      });

      await saveStoredJobs(workingList);
      setSaveMessage(`✅ Saved ${newJobs.length} repair job(s) successfully! (${newJobs.map((j) => j.job_no).join(', ')})`);
      onSaved?.('jobs', newJobs.length);
      if (isModal && onClose) {
        setTimeout(() => onClose(), 800);
      } else {
        setDraftJobs((prev) => prev.filter((j) => !j.selected));
      }
    } else {
      const selected = draftParts.filter((p) => p.selected && p.part_name.trim() !== '');
      if (selected.length === 0) {
        setScanError('Select at least one inventory item (with a Part Name) to save.');
        return;
      }

      const existingParts = getStoredParts();
      const updatedParts: Part[] = [...existingParts];
      const now = new Date().toISOString();
      let addedCount = 0;
      let mergedCount = 0;

      for (const d of selected) {
        const cleanName = d.part_name.trim();
        const existingIdx = mergeExistingStock
          ? updatedParts.findIndex((ep) => ep.part_name.trim().toLowerCase() === cleanName.toLowerCase())
          : -1;

        if (existingIdx >= 0) {
          const ep = updatedParts[existingIdx];
          updatedParts[existingIdx] = {
            ...ep,
            stock_quantity: (ep.stock_quantity || 0) + (Number(d.stock_quantity) || 0),
            cost_price: Number(d.cost_price) || ep.cost_price,
            margin_percent: Number(d.margin_percent) || ep.margin_percent,
            retail_price: Number(d.retail_price) || ep.retail_price,
            vendor_name: d.vendor_name.trim() || ep.vendor_name,
            category: d.category || ep.category,
          };
          mergedCount++;
        } else {
          updatedParts.unshift({
            id: uid('part'),
            part_name: cleanName,
            category: d.category || 'General / Multi-use Equipment',
            vendor_name: d.vendor_name.trim() || '',
            cost_price: Math.max(0, Number(d.cost_price) || 0),
            margin_percent: Math.max(0, Number(d.margin_percent) || defaultMargin),
            retail_price: Math.max(0, Number(d.retail_price) || 0),
            stock_quantity: Math.max(0, Number(d.stock_quantity) || 1),
            min_stock_alert: Math.max(0, Number(d.min_stock_alert) || 2),
            created_at: now,
          });
          addedCount++;
        }
      }

      saveStoredParts(updatedParts);
      setSaveMessage(
        `✅ Saved ${selected.length} inventory item(s)! (${addedCount} new, ${mergedCount} stock updated)`
      );
      onSaved?.('inventory', selected.length);
      if (isModal && onClose) {
        setTimeout(() => onClose(), 800);
      } else {
        setDraftParts((prev) => prev.filter((p) => !p.selected));
      }
    }
  };

  const selectedCount =
    mode === 'jobs'
      ? draftJobs.filter((j) => j.selected).length
      : draftParts.filter((p) => p.selected).length;

  const content = (
    <div className={isModal ? 'w-full max-w-6xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 space-y-5 shadow-2xl my-auto max-h-[94vh] overflow-y-auto' : 'space-y-5 max-w-6xl'}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-gradient-to-br from-amber-500/20 to-cyan-500/20 border border-amber-500/40">
            <Sparkles className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
              AI Handwritten Scanner & Editor
            </h2>
            <p className="text-xs text-slate-400">
              ලියපු Job Sheets / Stock Lists scan කරලා කැමති විදිහට edit කරලා system එකට add කරන්න
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowKeyPanel((prev) => !prev)}
            className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
              geminiKey.trim()
                ? 'text-emerald-300 bg-emerald-950/60 border-emerald-800 hover:bg-emerald-900/60'
                : 'text-amber-300 bg-amber-950/60 border-amber-700 hover:bg-amber-900/60 animate-pulse'
            }`}
            title="Configure Gemini AI Vision API Key"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{geminiKey.trim() ? 'AI Key Ready' : 'Setup AI Key'}</span>
          </button>

          {isModal && onClose && (
            <button
              type="button"
              onClick={() => {
                stopLiveCamera();
                onClose();
              }}
              className="p-2 rounded-xl text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center gap-2 bg-slate-950 p-1.5 rounded-2xl border border-slate-800 w-full sm:w-fit">
        <button
          type="button"
          onClick={() => {
            setMode('jobs');
            setScanError(null);
            setSaveMessage('');
          }}
          className={`flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            mode === 'jobs'
              ? 'bg-gradient-to-r from-cyan-600 to-teal-600 text-white shadow-lg'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Wrench className="w-4 h-4" />
          <span>Handwritten Jobs</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('inventory');
            setScanError(null);
            setSaveMessage('');
          }}
          className={`flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            mode === 'inventory'
              ? 'bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 shadow-lg'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Package className="w-4 h-4" />
          <span>Handwritten Inventory / Parts</span>
        </button>
      </div>

      {/* Collapsible Gemini API Key Setup Panel */}
      {showKeyPanel && (
        <div className="p-4 rounded-2xl bg-slate-950 border border-amber-700/70 space-y-3 animate-in fade-in duration-150">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-amber-400" /> Google Gemini AI Vision Key (Free Tier)
              </p>
              <p className="text-[11px] text-slate-400">
                Handwritten English, Singlish, and Sinhala notes ඉහළ නිරවද්‍යතාවයකින් scan කිරීමට ඔබේ free Gemini API Key එක දාන්න.
                (Key එක save වෙන්නේ ඔබේ device එකේ පමණි. Server environment variable <code className="text-cyan-400">GEMINI_API_KEY</code> set කළත් ස්වයංක්‍රීයව වැඩ කරයි.)
              </p>
            </div>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noreferrer"
              className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-cyan-300 bg-cyan-950 border border-cyan-800 hover:bg-cyan-900 flex items-center gap-1"
            >
              <span>Get Free Key</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="Paste AIzaSy... Gemini API Key here"
              className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono focus:border-amber-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleSaveGeminiKey}
              className="px-4 py-2 rounded-xl text-xs font-extrabold text-slate-950 bg-amber-400 hover:bg-amber-300 transition-all cursor-pointer flex items-center justify-center gap-1.5"
            >
              {keySavedFlash ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
              <span>{keySavedFlash ? 'Saved!' : 'Save Key'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Upload / Camera Action Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageSelected(f);
            e.target.value = '';
          }}
        />
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageSelected(f);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => cameraInputRef.current?.click()}
          className="py-3 px-4 rounded-xl text-xs font-extrabold text-slate-950 bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 shadow-lg flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-all"
        >
          <Camera className="w-4 h-4" />
          <span>📷 Take Photo (Camera)</span>
        </button>

        <button
          type="button"
          onClick={() => uploadInputRef.current?.click()}
          className="py-3 px-4 rounded-xl text-xs font-extrabold text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-all"
        >
          <Upload className="w-4 h-4 text-cyan-400" />
          <span>🖼️ Upload Photo / Gallery</span>
        </button>

        <button
          type="button"
          onClick={startLiveCamera}
          className="py-3 px-4 rounded-xl text-xs font-extrabold text-cyan-200 bg-cyan-950 hover:bg-cyan-900 border border-cyan-800 flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-all"
        >
          <Scan className="w-4 h-4 text-cyan-400" />
          <span>Live Screen Scanner</span>
        </button>
      </div>

      {/* Status Banners */}
      {scanError && (
        <div className="p-3 rounded-xl bg-red-950/70 border border-red-800 text-red-200 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{scanError}</span>
        </div>
      )}

      {scanSuccessMsg && (
        <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-800 text-emerald-200 text-xs flex items-start gap-2">
          <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">{scanSuccessMsg}</p>
            {scanNotes && <p className="text-[11px] text-emerald-300/80 mt-0.5">AI Note: {scanNotes}</p>}
          </div>
        </div>
      )}

      {saveMessage && (
        <div className="p-3 rounded-xl bg-cyan-950/80 border border-cyan-700 text-cyan-200 text-xs font-bold flex items-center gap-2">
          <Check className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>{saveMessage}</span>
        </div>
      )}

      {/* Side-by-Side Workspace: Original Photo + Editable Extracted Items */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Zoomable Photo Preview */}
        <div className="lg:col-span-5 glass-panel rounded-2xl border border-slate-800 p-3 space-y-3 bg-slate-950/60">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-300">Original Handwritten Photo</span>
            {imagePreview && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-mono text-slate-400 w-9 text-center">{Math.round(zoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Rotate 90°"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {!imagePreview ? (
            <div className="border-2 border-dashed border-slate-800 rounded-xl p-10 text-center space-y-2 bg-slate-950/40">
              <Camera className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-xs font-semibold text-slate-400">No photo selected yet</p>
              <p className="text-[11px] text-slate-500">
                Take a clear photo of your handwritten {mode === 'jobs' ? 'job notebook' : 'inventory / stock sheet'} above.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="overflow-auto max-h-[420px] rounded-xl bg-black/80 border border-slate-800 flex items-center justify-center p-2">
                <img
                  src={imagePreview}
                  alt="Handwritten sheet preview"
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transformOrigin: 'center center',
                    transition: 'transform 150ms ease',
                  }}
                  className="max-w-full rounded-lg"
                />
              </div>

              <button
                type="button"
                disabled={isScanning}
                onClick={() => handleRunAiScan()}
                className="w-full py-3 rounded-xl text-xs font-extrabold text-white bg-gradient-to-r from-cyan-600 via-teal-600 to-emerald-600 hover:from-cyan-500 hover:to-emerald-500 disabled:opacity-60 shadow-lg flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-all"
              >
                {isScanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Reading Handwriting with AI...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Scan {mode === 'jobs' ? 'Repair Jobs' : 'Inventory Items'} with AI</span>
                  </>
                )}
              </button>

              <p className="text-[10px] text-slate-500 text-center">
                Tip: If scanning fails or you don&apos;t have an AI key yet, you can still add rows manually on the right while viewing the photo!
              </p>
            </div>
          )}
        </div>

        {/* Right: Fully Editable Extracted Items */}
        <div className="lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              {mode === 'jobs'
                ? `Extracted Repair Jobs (${draftJobs.length})`
                : `Extracted Inventory Parts (${draftParts.length})`}
            </h3>

            <div className="flex flex-wrap items-center gap-2">
              {mode === 'inventory' && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mergeExistingStock}
                    onChange={(e) => setMergeExistingStock(e.target.checked)}
                    className="rounded border-slate-700 text-amber-500 focus:ring-amber-500"
                  />
                  <span>Add qty to existing part name</span>
                </label>
              )}

              <button
                type="button"
                onClick={() => {
                  if (mode === 'jobs') {
                    setDraftJobs((prev) => [...prev, createBlankJob()]);
                  } else {
                    setDraftParts((prev) => [...prev, createBlankInventoryItem(defaultMargin)]);
                  }
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-bold text-cyan-300 bg-cyan-950/70 border border-cyan-800 hover:bg-cyan-900 flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Blank {mode === 'jobs' ? 'Job' : 'Item'}</span>
              </button>
            </div>
          </div>

          {/* Jobs Editor List */}
          {mode === 'jobs' && (
            <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
              {draftJobs.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-950/50 p-8 text-center space-y-2">
                  <Wrench className="w-7 h-7 text-slate-600 mx-auto" />
                  <p className="text-xs font-semibold text-slate-400">
                    Scan a handwritten job sheet or click &quot;Add Blank Job&quot; to begin editing.
                  </p>
                </div>
              ) : (
                draftJobs.map((job, idx) => {
                  const partsTotal = job.parts.reduce(
                    (sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.unit_price) || 0),
                    0
                  );
                  const netBalance = Math.max(
                    0,
                    partsTotal + (Number(job.labor_charge) || 0) - (Number(job.advance_deposit) || 0)
                  );

                  return (
                    <div
                      key={job._id}
                      className={`p-4 rounded-2xl border space-y-3 transition-all ${
                        job.selected
                          ? 'bg-slate-950 border-cyan-800/80'
                          : 'bg-slate-950/40 border-slate-800 opacity-60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
                        <button
                          type="button"
                          onClick={() => updateDraftJob(job._id, { selected: !job.selected })}
                          className="flex items-center gap-2 text-xs font-bold text-cyan-300 cursor-pointer"
                        >
                          {job.selected ? (
                            <CheckSquare className="w-4 h-4 text-cyan-400" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-500" />
                          )}
                          <span>Job #{idx + 1}</span>
                        </button>

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono font-bold text-emerald-400">
                            Net: LKR {netBalance.toLocaleString()}
                          </span>
                          <button
                            type="button"
                            onClick={() => duplicateDraftJob(job)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-white bg-slate-900 border border-slate-800 cursor-pointer"
                            title="Duplicate job"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeDraftJob(job._id)}
                            className="p-1.5 rounded-lg text-red-400 hover:text-white bg-red-950/60 border border-red-900 cursor-pointer"
                            title="Remove job"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Customer Name</label>
                          <input
                            type="text"
                            value={job.customer_name}
                            onChange={(e) => updateDraftJob(job._id, { customer_name: e.target.value })}
                            placeholder="Customer Name"
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Phone Number</label>
                          <input
                            type="text"
                            value={job.phone_number}
                            onChange={(e) => updateDraftJob(job._id, { phone_number: e.target.value })}
                            placeholder="07XXXXXXXX"
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white font-mono focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Machine Category</label>
                          <select
                            value={job.machine_category}
                            onChange={(e) => updateDraftJob(job._id, { machine_category: e.target.value })}
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          >
                            {EQUIPMENT_CATEGORIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Brand / Model</label>
                          <input
                            type="text"
                            value={job.brand_model}
                            onChange={(e) => updateDraftJob(job._id, { brand_model: e.target.value })}
                            placeholder="e.g. Stihl MS180"
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] text-slate-400 mb-0.5">Reported Fault / Repair Note</label>
                          <input
                            type="text"
                            value={job.reported_fault}
                            onChange={(e) => updateDraftJob(job._id, { reported_fault: e.target.value })}
                            placeholder="e.g. Carburetor service, pull cord broken"
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Status</label>
                          <select
                            value={job.status}
                            onChange={(e) => updateDraftJob(job._id, { status: e.target.value as JobStatus })}
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          >
                            <option value="Pending">Pending</option>
                            <option value="In Progress">In Progress</option>
                            <option value="Completed">Completed</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Technician (Optional)</label>
                          <input
                            type="text"
                            value={job.assigned_technician_name}
                            onChange={(e) => updateDraftJob(job._id, { assigned_technician_name: e.target.value })}
                            placeholder="Technician Name"
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Labor Charge (LKR)</label>
                          <input
                            type="number"
                            min="0"
                            value={job.labor_charge}
                            onChange={(e) => updateDraftJob(job._id, { labor_charge: Number(e.target.value) || 0 })}
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-emerald-300 font-mono focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">Advance Deposit (LKR)</label>
                          <input
                            type="number"
                            min="0"
                            value={job.advance_deposit}
                            onChange={(e) => updateDraftJob(job._id, { advance_deposit: Number(e.target.value) || 0 })}
                            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-amber-300 font-mono focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Job Parts Sub-Editor */}
                      <div className="pt-2 border-t border-slate-800/80 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-slate-300">
                            Parts Used ({job.parts.length}) — LKR {partsTotal.toLocaleString()}
                          </span>
                          <button
                            type="button"
                            onClick={() => addPartToDraftJob(job._id)}
                            className="text-[11px] font-bold text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Add Part
                          </button>
                        </div>
                        {job.parts.map((part) => (
                          <div key={part.id} className="grid grid-cols-12 gap-1.5 items-center text-[11px]">
                            <input
                              type="text"
                              value={part.part_name}
                              onChange={(e) =>
                                updateDraftJobPart(job._id, part.id, { part_name: e.target.value })
                              }
                              placeholder="Part Name"
                              className="col-span-5 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-white focus:border-cyan-500 focus:outline-none"
                            />
                            <input
                              type="number"
                              min="1"
                              value={part.quantity}
                              onChange={(e) =>
                                updateDraftJobPart(job._id, part.id, { quantity: Number(e.target.value) || 1 })
                              }
                              title="Qty"
                              className="col-span-2 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-white font-mono text-center focus:border-cyan-500 focus:outline-none"
                            />
                            <input
                              type="number"
                              min="0"
                              value={part.unit_price}
                              onChange={(e) =>
                                updateDraftJobPart(job._id, part.id, { unit_price: Number(e.target.value) || 0 })
                              }
                              title="Unit Price"
                              className="col-span-4 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-emerald-300 font-mono focus:border-cyan-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => removeDraftJobPart(job._id, part.id)}
                              className="col-span-1 p-1 text-red-400 hover:text-red-300 cursor-pointer flex justify-center"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Inventory Editor List */}
          {mode === 'inventory' && (
            <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
              {draftParts.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-950/50 p-8 text-center space-y-2">
                  <Package className="w-7 h-7 text-slate-600 mx-auto" />
                  <p className="text-xs font-semibold text-slate-400">
                    Scan a handwritten inventory/stock sheet or click &quot;Add Blank Item&quot; to begin editing.
                  </p>
                </div>
              ) : (
                draftParts.map((part, idx) => (
                  <div
                    key={part._id}
                    className={`p-3.5 rounded-2xl border space-y-2.5 transition-all ${
                      part.selected
                        ? 'bg-slate-950 border-amber-800/70'
                        : 'bg-slate-950/40 border-slate-800 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
                      <button
                        type="button"
                        onClick={() => updateDraftPart(part._id, { selected: !part.selected })}
                        className="flex items-center gap-2 text-xs font-bold text-amber-300 cursor-pointer"
                      >
                        {part.selected ? (
                          <CheckSquare className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-500" />
                        )}
                        <span>Part #{idx + 1}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => removeDraftPart(part._id)}
                        className="p-1.5 rounded-lg text-red-400 hover:text-white bg-red-950/60 border border-red-900 cursor-pointer"
                        title="Remove item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
                      <div className="col-span-2 sm:col-span-3">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Part Name *</label>
                        <input
                          type="text"
                          value={part.part_name}
                          onChange={(e) => updateDraftPart(part._id, { part_name: e.target.value })}
                          placeholder="e.g. Spark Plug NGK"
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-3">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Category</label>
                        <select
                          value={part.category}
                          onChange={(e) => updateDraftPart(part._id, { category: e.target.value })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-white focus:border-amber-500 focus:outline-none"
                        >
                          {EQUIPMENT_CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-2">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Vendor / Supplier</label>
                        <input
                          type="text"
                          value={part.vendor_name}
                          onChange={(e) => updateDraftPart(part._id, { vendor_name: e.target.value })}
                          placeholder="Shop / Supplier"
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Cost (LKR)</label>
                        <input
                          type="number"
                          min="0"
                          value={part.cost_price}
                          onChange={(e) => updateDraftPart(part._id, { cost_price: Number(e.target.value) || 0 })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-white font-mono focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Margin %</label>
                        <input
                          type="number"
                          min="0"
                          value={part.margin_percent}
                          onChange={(e) => updateDraftPart(part._id, { margin_percent: Number(e.target.value) || 0 })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-amber-300 font-mono focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Retail (LKR)</label>
                        <input
                          type="number"
                          min="0"
                          value={part.retail_price}
                          onChange={(e) => updateDraftPart(part._id, { retail_price: Number(e.target.value) || 0 })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-emerald-300 font-mono focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-[10px] text-slate-400 mb-0.5">Stock Qty</label>
                        <input
                          type="number"
                          min="0"
                          value={part.stock_quantity}
                          onChange={(e) => updateDraftPart(part._id, { stock_quantity: Number(e.target.value) || 0 })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-cyan-300 font-mono font-bold focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Save Footer */}
          {((mode === 'jobs' && draftJobs.length > 0) || (mode === 'inventory' && draftParts.length > 0)) && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-800">
              <span className="text-xs text-slate-400">
                Ready to save <b className="text-white">{selectedCount}</b> selected{' '}
                {mode === 'jobs' ? 'job card(s)' : 'inventory item(s)'}.
              </span>

              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => {
                    if (mode === 'jobs') setDraftJobs([]);
                    else setDraftParts([]);
                    setSaveMessage('');
                  }}
                  className="px-3.5 py-2.5 rounded-xl text-xs font-bold text-slate-400 bg-slate-950 border border-slate-800 hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Clear List
                </button>
                <button
                  type="button"
                  onClick={handleSaveSelected}
                  disabled={selectedCount === 0}
                  className="px-5 py-2.5 rounded-xl text-xs font-extrabold text-white bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 shadow-lg flex items-center gap-2 cursor-pointer active:scale-95 transition-all"
                >
                  <Save className="w-4 h-4" />
                  <span>
                    Save {selectedCount} {mode === 'jobs' ? 'Job(s)' : 'Item(s)'} to System
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Camera Viewfinder Portal */}
      {isLiveCameraOpen &&
        mounted &&
        createPortal(
          <div className="fixed inset-0 z-[99999999] bg-slate-950/95 flex flex-col items-center justify-between p-4">
            <div className="w-full max-w-lg flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
                <Scan className="w-5 h-5 text-amber-400 animate-pulse" />
                <span>Align Handwritten {mode === 'jobs' ? 'Job Sheet' : 'Stock List'}</span>
              </div>
              <button
                type="button"
                onClick={stopLiveCamera}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white bg-slate-900 border border-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="w-full max-w-lg my-auto aspect-[3/4] bg-black rounded-3xl overflow-hidden relative border-2 border-amber-500/50 shadow-2xl">
              <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
              <div className="absolute inset-6 border-2 border-dashed border-cyan-400/80 rounded-2xl pointer-events-none flex items-end justify-center pb-4">
                <span className="bg-slate-950/90 px-3 py-1 rounded-full border border-amber-500 text-amber-300 text-xs font-bold">
                  Keep handwriting clear & well-lit
                </span>
              </div>
            </div>

            <div className="w-full max-w-lg flex items-center gap-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={stopLiveCamera}
                className="px-4 py-3 rounded-xl text-xs font-semibold text-slate-400 bg-slate-900 border border-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={captureFromLiveCamera}
                className="flex-1 py-3 rounded-xl text-xs font-extrabold text-slate-950 bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 shadow-xl flex items-center justify-center gap-2 cursor-pointer active:scale-95"
              >
                <Camera className="w-4 h-4" /> Capture Photo
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );

  if (!isModal) return content;

  return createPortal(
    <div className="fixed inset-0 z-[99999] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      {content}
    </div>,
    document.body
  );
}
