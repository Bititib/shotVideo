import React from 'react';
import PriceMonitorPanel from './PriceMonitorPanel';

export default function PriceMonitorPage() {
  return (
    <div className="p-4 md:p-6 max-w-[1400px] mx-auto">
      <PriceMonitorPanel standalone />
    </div>
  );
}
