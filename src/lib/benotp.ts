import axios from 'axios';

export interface BenOtpConfig {
  baseUrl: string;
  apiKey: string;
  defaultServer: string;
  markupPercent: number;
}

export function getBenOtpConfig(): BenOtpConfig {
  const baseUrl = (process.env.BENOTP_API_URL || 'https://benotp.com/api/v1').replace(/\/+$/, '');
  const apiKey = (process.env.BENOTP_API_KEY || '').trim();
  const defaultServer = (process.env.BENOTP_DEFAULT_SERVER || 'usa_server_2').trim();
  const rawMarkup = Number(process.env.BENOTP_MARKUP_PERCENT ?? '20');
  const markupPercent = Number.isFinite(rawMarkup) && rawMarkup >= 0 ? rawMarkup : 20;

  return { baseUrl, apiKey, defaultServer, markupPercent };
}

export function applyMarkup(providerCost: number, markupPercent?: number): number {
  const pct = markupPercent ?? getBenOtpConfig().markupPercent;
  const selling = providerCost * (1 + pct / 100);
  return Math.ceil(selling);
}

function getHeaders(apiKey: string): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    // Supports BenOTP API key auth without hardcoding secrets in code.
    Authorization: `Bearer ${apiKey}`,
    'X-API-Key': apiKey,
  };
}

function ensureApiKey(config: BenOtpConfig): void {
  if (!config.apiKey) {
    throw new Error('BENOTP_API_KEY is not configured on the server.');
  }
}

function otpServerUrl(config: BenOtpConfig, server?: string): string {
  const srv = encodeURIComponent((server || config.defaultServer).trim());
  return `${config.baseUrl}/otp/${srv}`;
}

export interface BenOtpOrderResult {
  raw: any;
  providerOrderId: string | null;
  phoneNumber: string | null;
  cost: number | null;
  status: string;
}

export interface BenOtpStatusResult {
  raw: any;
  status: 'pending' | 'received' | 'cancelled' | 'expired' | 'unknown';
  otpCode: string | null;
  smsText: string | null;
}

/**
 * Fetch available services/prices from a BenOTP server.
 * Adjust path/query params once confirmed against your authenticated BenOTP API docs.
 */
export async function fetchBenOtpServices(params: {
  server?: string;
  country?: string;
} = {}): Promise<any> {
  const config = getBenOtpConfig();
  ensureApiKey(config);

  const res = await axios.get(`${otpServerUrl(config, params.server)}/services`, {
    params: params.country ? { country: params.country } : undefined,
    headers: getHeaders(config.apiKey),
    timeout: 15000,
  });
  return res.data;
}

/**
 * Purchase a virtual foreign number from BenOTP.
 */
export async function orderBenOtpNumber(params: {
  server?: string;
  country: string;
  service: string;
}): Promise<BenOtpOrderResult> {
  const config = getBenOtpConfig();
  ensureApiKey(config);

  const res = await axios.post(
    `${otpServerUrl(config, params.server)}/buy`,
    {
      country: params.country,
      service: params.service,
    },
    {
      headers: getHeaders(config.apiKey),
      timeout: 20000,
    },
  );

  const data = res.data || {};
  const payload = data.data || data;

  return {
    raw: data,
    providerOrderId: payload.order_id ?? payload.id ?? payload.activation_id ?? null,
    phoneNumber: payload.phone_number ?? payload.phone ?? payload.number ?? null,
    cost: payload.cost !== undefined ? Number(payload.cost) : payload.price !== undefined ? Number(payload.price) : null,
    status: String(payload.status || 'pending').toLowerCase(),
  };
}

/**
 * Check SMS/OTP delivery status for an active BenOTP order.
 */
export async function checkBenOtpStatus(params: {
  server?: string;
  orderId: string;
}): Promise<BenOtpStatusResult> {
  const config = getBenOtpConfig();
  ensureApiKey(config);

  const res = await axios.get(
    `${otpServerUrl(config, params.server)}/status/${encodeURIComponent(params.orderId)}`,
    {
      headers: getHeaders(config.apiKey),
      timeout: 15000,
    },
  );

  const data = res.data || {};
  const payload = data.data || data;
  const rawStatus = String(payload.status || '').toLowerCase();
  const otpCode = payload.otp ?? payload.code ?? null;
  const smsText = payload.sms ?? payload.message ?? payload.text ?? null;

  let status: BenOtpStatusResult['status'] = 'pending';
  if (otpCode || rawStatus.includes('received') || rawStatus.includes('complete') || rawStatus === 'ok') {
    status = 'received';
  } else if (rawStatus.includes('cancel')) {
    status = 'cancelled';
  } else if (rawStatus.includes('expire')) {
    status = 'expired';
  }

  return { raw: data, status, otpCode: otpCode ? String(otpCode) : null, smsText: smsText ? String(smsText) : null };
}

/**
 * Cancel an active BenOTP order to trigger provider refund.
 */
export async function cancelBenOtpOrder(params: {
  server?: string;
  orderId: string;
}): Promise<any> {
  const config = getBenOtpConfig();
  ensureApiKey(config);

  const res = await axios.post(
    `${otpServerUrl(config, params.server)}/cancel/${encodeURIComponent(params.orderId)}`,
    {},
    {
      headers: getHeaders(config.apiKey),
      timeout: 15000,
    },
  );
  return res.data;
}
