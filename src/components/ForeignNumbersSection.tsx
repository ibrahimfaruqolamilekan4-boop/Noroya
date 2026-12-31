import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Copy, RefreshCw, CheckCircle2, Clock, AlertTriangle } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { withFreshSession } from '../lib/authSession';

interface ForeignNumberPrice {
  id: string;
  country_code: string;
  country_name: string;
  service_code: string;
  service_name: string;
  provider_server: string;
  price: number;
  is_active: boolean;
}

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
  expires_at?: string;
  created_at: string;
}

export default function ForeignNumbersSection() {
  const [prices, setPrices] = useState<ForeignNumberPrice[]>([]);
  const [loadingPrices, setLoadingPrices] = useState(true);
  const [country, setCountry] = useState('');
  const [service, setService] = useState('');
  const [acceptedRules, setAcceptedRules] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [orders, setOrders] = useState<VirtualNumberOrder[]>([]);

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
    setLoadingPrices(true);
    try {
      const data = await authedFetch('/api/numbers/prices');
      const list: ForeignNumberPrice[] = Array.isArray(data?.prices) ? data.prices : [];
      setPrices(list);
      if (list.length > 0) {
        setCountry((prev) => prev || list[0].country_code);
        const matchingForCountry = list.filter((p) => p.country_code === (country || list[0].country_code));
        if (matchingForCountry.length > 0) {
          setService((prev) => prev || matchingForCountry[0].service_code);
        }
      }
    } catch {
      // Table may not be migrated yet in preview environments.
    } finally {
      setLoadingPrices(false);
    }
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
    loadPrices();
    loadOrders();
  }, []);

  const countries = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of prices) {
      if (!map.has(p.country_code)) map.set(p.country_code, p.country_name);
    }
    return Array.from(map.entries()).map(([code, name]) => ({ code, name }));
  }, [prices]);

  const servicesForCountry = useMemo(() => {
    return prices.filter((p) => p.country_code === country);
  }, [prices, country]);

  const selectedOption = useMemo(() => {
    return servicesForCountry.find((p) => p.service_code === service) || servicesForCountry[0] || null;
  }, [servicesForCountry, service]);

  const handleCountryChange = (newCountry: string) => {
    setCountry(newCountry);
    const first = prices.find((p) => p.country_code === newCountry);
    if (first) setService(first.service_code);
  };

  const handleOrder = async () => {
    if (!selectedOption) {
      toast.error('Please select a country and service.');
      return;
    }
    if (!acceptedRules) {
      toast.error('Please agree to the OTP rules before buying a number.');
      return;
    }
    setLoading(true);
    try {
      const data = await authedFetch('/api/numbers/order', {
        method: 'POST',
        body: JSON.stringify({
          server: selectedOption.provider_server,
          country: selectedOption.country_code,
          service: selectedOption.service_code,
        }),
      });
      toast.success('Foreign number assigned! Stay on this page until your OTP arrives.');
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
          toast('No SMS yet. Please stay on this page and check again in a few seconds.');
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to check OTP status.');
    } finally {
      setCheckingId(null);
    }
  };

  const copyText = (text?: string, label = 'Copied') => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success(label);
  };

  return (
    <div className="space-y-6">
      {/* Important Rules Banner */}
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold">Important Rules — Please Read Before Buying</h3>
            <ul className="text-xs sm:text-sm space-y-1 list-disc list-inside text-amber-900">
              <li><strong>15-minute validity:</strong> The OTP code you receive only lasts <strong>15 minutes</strong>.</li>
              <li><strong>Do not leave this page:</strong> Once you request an OTP, stay on this website until your OTP code appears.</li>
              <li><strong>Non-refundable:</strong> Funds paid for a foreign number are <strong>not refundable</strong> once requested.</li>
            </ul>
          </div>
        </div>
      </div>

      {/* Purchase Card */}
      <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-emerald-50 text-emerald-700">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-gray-900">Foreign Virtual Numbers</h2>
            <p className="text-sm text-gray-500">Pick a country and app to get a virtual number for OTP verification.</p>
          </div>
        </div>

        {loadingPrices ? (
          <div className="py-6 text-sm text-gray-500">Loading available numbers &amp; prices...</div>
        ) : countries.length === 0 ? (
          <div className="py-6 text-sm text-gray-500">
            No foreign numbers are currently available. Please check back shortly.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Country</span>
                <select
                  value={country}
                  onChange={(e) => handleCountryChange(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-gray-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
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
                  {servicesForCountry.map((s) => (
                    <option key={s.service_code} value={s.service_code}>
                      {s.service_name} — ₦{Number(s.price).toLocaleString()}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {selectedOption && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 border border-emerald-100 px-4 py-3">
                <span className="text-sm text-emerald-900 font-medium">
                  {selectedOption.country_name} · {selectedOption.service_name}
                </span>
                <span className="text-lg font-extrabold text-emerald-800">
                  ₦{Number(selectedOption.price).toLocaleString()}
                </span>
              </div>
            )}

            <label className="mt-4 flex items-start gap-2.5 text-xs text-gray-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={acceptedRules}
                onChange={(e) => setAcceptedRules(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-emerald-700 rounded"
              />
              <span>
                I understand the OTP lasts <strong>15 minutes</strong>, I must <strong>stay on this page</strong> until my OTP arrives, and funds are <strong>non-refundable</strong>.
              </span>
            </label>

            <button
              onClick={handleOrder}
              disabled={loading || !selectedOption || !acceptedRules}
              className="mt-4 w-full md:w-auto px-6 py-2.5 rounded-xl text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 transition-colors"
            >
              {loading
                ? 'Requesting number...'
                : selectedOption
                  ? `Get Number — ₦${Number(selectedOption.price).toLocaleString()}`
                  : 'Get Foreign Number'}
            </button>
          </>
        )}
      </div>

      {/* Orders List */}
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
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      onClick={() => handleCheckStatus(order.id)}
                      disabled={checkingId === order.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {checkingId === order.id ? 'Checking...' : 'Check SMS / OTP'}
                    </button>
                    <span className="text-[11px] text-amber-700 font-medium">
                      Stay on this page until your OTP arrives (valid 15 mins · non-refundable).
                    </span>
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
