'use client';

import React from 'react';
import HandwrittenScanner from '@/components/HandwrittenScannerModal';

export default function ScanPage() {
  return (
    <div className="animate-in fade-in duration-300 pb-20 md:pb-6">
      <HandwrittenScanner initialMode="jobs" isModal={false} />
    </div>
  );
}
