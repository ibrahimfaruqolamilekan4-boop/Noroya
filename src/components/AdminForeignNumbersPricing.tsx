import React, { useEffect, useState } from 'react';
import { Globe, Plus, Save, RefreshCw } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { withFreshSession } from '../lib/authSession';

interface ForeignNumberPriceRow {
  id: string;
  country_code: string;
  country_name: string;
  service_code: string;
  service_name: string;
  provider_server: string;
  price: number;
  is_active: boolean;
  updated_at?: string;
}

export default function AdminForeignNumbersPricing() {
  const [rows, setRows] = useState<ForeignNumberPriceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [newRow, setNewRow] = useState({
    country_code: 'US',
    country_name: 'United States (+1)',
    service_code: '',
    service_name: '',
    provider_server: 'usa_server_2',
    price: '',
  });

  const authedFetch = async (url: string, options?: RequestInit) => {
    return withFreshSession(async (session) => {
      const res = await fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
          ...(options?.headers || {}),
        },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || json?.message || `Request failed (${res.status})`);
      return json;
    });
  };

  const loadPrices = async () => {
    setLoading(true);
    try {
      const data = await authedFetch('/api/admin/numbers/prices');
      setRows(Array.isArray(data?.prices) ? data.prices : []);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load foreign number prices.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPrices();
  }, []);

  const handleSaveRow = async (row: ForeignNumberPriceRow) => {
    const key = `${row.country_code}-${row.service_code}`;
    setSavingKey(key);
    try {
      const data = await authedFetch('/api/admin/numbers/prices', {
        method: 'PUT',
        body: JSON.stringify(row),
      });
      if (data?.item) {
        setRows((prev) => prev.map((r) => (r.id === row.id ? data.item : r)));
      }
      toast.success(`Saved ${row.country_code} · ${row.service_name} at ₦${Number(row.price).toLocaleString()}`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save price.');
    } finally {
      setSavingKey(null);
    }
  };

  const handleAddRow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRow.country_code.trim() || !newRow.service_code.trim()) {
      toast.error('Country code and service code are required.');
      return;
    }
    const priceNum = Number(newRow.price);
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      toast.error('Enter a valid price in Naira.');
      return;
    }

    setSavingKey('new');
    try {
      await authedFetch('/api/admin/numbers/prices', {
        method: 'PUT',
        body: JSON.stringify({
          country_code: newRow.country_code.trim().toUpperCase(),
          country_name: newRow.country_name.trim() || newRow.country_code.trim().toUpperCase(),
          service_code: newRow.service_code.trim().toLowerCase(),
          service_name: newRow.service_name.trim() || newRow.service_code.trim().toUpperCase(),
          provider_server: newRow.provider_server.trim() || 'usa_server_2',
          price: priceNum,
          is_active: true,
        }),
      });
      toast.success('Foreign number price saved!');
      setNewRow({
        country_code: 'US',
        country_name: 'United States (+1)',
        service_code: '',
        service_name: '',
        provider_server: 'usa_server_2',
        price: '',
      });
      await loadPrices();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to add price.');
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-600/20 text-emerald-400 flex items-center justify-center">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Foreign Numbers Pricing</h2>
            <p className="text-xs text-slate-400">
              Set the exact Naira (₦) price users see and pay for each country &amp; app. Changes take effect immediately.
            </p>
          </div>
        </div>
        <button
          onClick={loadPrices}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Add / Update new country + service */}
      <form onSubmit={handleAddRow} className="bg-slate-800/60 border border-slate-700 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Country Code</label>
          <input
            value={newRow.country_code}
            onChange={(e) => setNewRow((p) => ({ ...p, country_code: e.target.value }))}
            placeholder="US"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Country Name</label>
          <input
            value={newRow.country_name}
            onChange={(e) => setNewRow((p) => ({ ...p, country_name: e.target.value }))}
            placeholder="United States (+1)"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Service Code</label>
          <input
            value={newRow.service_code}
            onChange={(e) => setNewRow((p) => ({ ...p, service_code: e.target.value }))}
            placeholder="whatsapp"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Service Name</label>
          <input
            value={newRow.service_name}
            onChange={(e) => setNewRow((p) => ({ ...p, service_name: e.target.value }))}
            placeholder="WhatsApp"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Price (₦)</label>
          <input
            type="number"
            min="0"
            value={newRow.price}
            onChange={(e) => setNewRow((p) => ({ ...p, price: e.target.value }))}
            placeholder="1500"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-white"
          />
        </div>
        <button
          type="submit"
          disabled={savingKey === 'new'}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" />
          Add / Save
        </button>
      </form>

      {/* Existing prices table */}
      <div className="bg-slate-800/60 border border-slate-700 rounded-2xl overflow-x-auto">
        {loading ? (
          <div className="p-6 text-sm text-slate-400">Loading foreign number prices...</div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-sm text-slate-400">
            No prices configured yet. Run <code>migrations/018_foreign_number_prices.sql</code> in Supabase or add a row above.
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900/60 text-slate-400 uppercase text-[10px]">
              <tr>
                <th className="px-4 py-3">Country</th>
                <th className="px-4 py-3">Service</th>
                <th className="px-4 py-3">Server</th>
                <th className="px-4 py-3">Price (₦)</th>
                <th className="px-4 py-3">Active</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/60">
              {rows.map((row) => {
                const key = `${row.country_code}-${row.service_code}`;
                return (
                  <tr key={row.id || key} className="hover:bg-slate-700/20">
                    <td className="px-4 py-3 text-slate-200 font-medium">
                      {row.country_name} <span className="text-slate-500">({row.country_code})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-200">
                      {row.service_name} <span className="text-slate-500">({row.service_code})</span>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        value={row.provider_server}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, provider_server: e.target.value } : r))
                          )
                        }
                        className="w-32 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min="0"
                        value={row.price}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, price: Number(e.target.value) } : r))
                          )
                        }
                        className="w-28 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white font-semibold"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={row.is_active}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, is_active: e.target.checked } : r))
                          )
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => handleSaveRow(row)}
                        disabled={savingKey === key}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {savingKey === key ? 'Saving...' : 'Save'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
