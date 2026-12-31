import React, { useEffect, useState } from 'react';
import { Globe, Copy, RefreshCw, XCircle, CheckCircle2, Clock } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { withFreshSession } from '../lib/authSession';

interface VirtualNumberOrder {
  id: string;
  provider_server: string;
  country_code: string;
  service_code: string;
  service_name?: string;
  phone_number?: string;
  otp_code?: string;
  sms_text?: string;
  amount_charged: number;
  status: 'pending' | 'received' | 'cancelled' | 'expired' | 'failed' | 'refunded';
  created_at: string;
}

const DEFAULT_COUNTRIES = [
  { code: 'US', label: 'United States (+1)', server: 'usa_server_2' },
  { code: 'GB', label: 'United Kingdom (+44)', server: 'usa_server_2' },
  { code: 'CA', label: 'Canada (+1)', server: 'usa_server_2' },
  { code: 'DE', label: 'Germany (+49)', server: 'usa_server_2' },
];

const DEFAULT_SERVICES = [
  { code: 'whatsapp', label: 'WhatsApp' },
  { code: 'telegram', label: 'Telegram' },
  { code: 'instagram', label: 'Instagram' },
  { code: 'google', label: 'Google / Gmail' },
  { code: 'discord', label: 'Discord' },
  { code: 'tiktok', label: 'TikTok' },
];

export default function ForeignNumbersSection() {
  const [country, setCountry] = useState(DEFAULT_COUNTRIES[0].code);
  const [service, setService] = useState(DEFAULT_SERVICES[0].code);
  const [loading, setLoading] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [orders, setOrders] = useState<VirtualNumberOrder[]>([]);

  const selectedCountry = DEFAULT_COUNTRIES.find((c) => c.code === country) || DEFAULT_COUNTRIES[0];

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

  const loadOrders = async () => {
    try {
      const data = await authedFetch('/api/numbers/orders');
      setOrders(Array.isArray(data?.orders) ? data.orders : []);
    } catch {
      // Backend routes may not be wired yet in preview environments.
    }
  };

  useEffect(() => {
    loadOrders();
  }, []);

  const handleOrder = async () => {
    setLoading(true);
    try {
      const data = await authedFetch('/api/numbers/order', {
        method: 'POST',
        body: JSON.stringify({
          server: selectedCountry.server,
          country,
          service,
        }),
      });
      toast.success('Foreign number assigned!');
      if (data?.order) {
        setOrders((prev) => [data.order, ...prev]);
      } else {
        await loadOrders();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not order number right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckStatus = async (orderId: string) => {
    setCheckingId(orderId);
    try {
      const data = await authedFetch(`/api/numbers/order/${encodeURIComponent(orderId)}`);
      if (data?.order) {
        setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order : o)));
        if (data.order.otp_code) {
          toast.success(`OTP received: ${data.order.otp_code}`);
        } else {
          toast('No SMS yet. Try again in a few seconds.');
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to check OTP status.');
    } finally {
      setCheckingId(null);
    }
  };

  const handleCancel = async (orderId: string) => {
    setCancellingId(orderId);
    try {
      const data = await authedFetch(`/api/numbers/order/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST',
      });
      if (data?.order) {
        setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order : o)));
      }
      toast.success('Order cancelled.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to cancel order.');
    } finally {
      setCancellingId(null);
    }
  };

  const copyText = (text?: string, label = 'Copied') => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success(label);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-emerald-50 text-emerald-700">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-gray-900">Foreign Virtual Numbers</h2>
            <p className="text-sm text-gray-500">Get temporary numbers worldwide for instant SMS/OTP verification.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block">
            <span className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Country</span>
            <select
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-gray-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {DEFAULT_COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Service / App</span>
            <select
              value={service}
              onChange={(e) => setService(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-gray-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {DEFAULT_SERVICES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <button
          onClick={handleOrder}
          disabled={loading}
          className="mt-4 w-full md:w-auto px-6 py-2.5 rounded-xl text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 transition-colors"
        >
          {loading ? 'Requesting number...' : 'Get Foreign Number'}
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
        <h3 className="text-base font-bold text-gray-900 mb-3">Your Number Orders</h3>
        {orders.length === 0 ? (
          <p className="text-sm text-gray-500">No foreign number orders yet.</p>
        ) : (
          <div className="space-y-3">
            {orders.map((order) => (
              <div key={order.id} className="rounded-xl border border-gray-200 p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-gray-900">
                      {order.service_name || order.service_code.toUpperCase()} ({order.country_code})
                    </div>
                    <div className="text-xs text-gray-500">
                      ₦{Number(order.amount_charged || 0).toLocaleString()} · {new Date(order.created_at).toLocaleString()}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full bg-gray-100 text-gray-700 capitalize">
                    {order.status === 'received' ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <Clock className="w-3.5 h-3.5" />}
                    {order.status}
                  </span>
                </div>

                {order.phone_number && (
                  <div className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                    <span className="font-mono text-sm font-semibold text-gray-900">{order.phone_number}</span>
                    <button
                      onClick={() => copyText(order.phone_number, 'Phone number copied')}
                      className="text-emerald-700 hover:text-emerald-800 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy
                    </button>
                  </div>
                )}

                {order.otp_code && (
                  <div className="flex items-center justify-between bg-emerald-50 rounded-lg px-3 py-2">
                    <span className="font-mono text-sm font-bold text-emerald-900">OTP: {order.otp_code}</span>
                    <button
                      onClick={() => copyText(order.otp_code, 'OTP copied')}
                      className="text-emerald-700 hover:text-emerald-800 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy
                    </button>
                  </div>
                )}

                {order.status === 'pending' && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => handleCheckStatus(order.id)}
                      disabled={checkingId === order.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {checkingId === order.id ? 'Checking...' : 'Check SMS / OTP'}
                    </button>
                    <button
                      onClick={() => handleCancel(order.id)}
                      disabled={cancellingId === order.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      {cancellingId === order.id ? 'Cancelling...' : 'Cancel & Refund'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
