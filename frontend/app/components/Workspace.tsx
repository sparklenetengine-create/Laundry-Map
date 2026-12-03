'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { ArrowUpRight, Check, Clock3, LocateFixed, LogIn, LogOut, MapPin, PackageCheck, Shirt, Sparkles, WashingMachine } from 'lucide-react';
import Brand from './Brand';
import { fetchApi, getApiBaseUrl, getSocketBaseUrl } from '../api-client';
import { corridorZones } from '../corridor';

const serviceLabels: Record<string, string> = {
  WASH_AND_FOLD: 'Wash & fold', EXPRESS_6H: 'Express 6h', DRY_CLEANING: 'Dry cleaning',
  DUVET_BEDDING: 'Duvet & bedding', IRONING: 'Ironing', IRONING_ONLY: 'Ironing only',
};
const statusLabels: Record<string, string> = {
  CREATED: 'Order received', DRIVER_ASSIGNED_FOR_PICKUP: 'Courier heading to you', PICKED_UP: 'Picked up',
  AT_LAUNDROMAT: 'At the laundromat', PROCESSING: 'Being cared for', READY_FOR_DELIVERY: 'Ready to come home',
  DRIVER_ASSIGNED_FOR_DROPOFF: 'On the way back', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
  PENDING_PAYMENT: 'Awaiting payment', PAID_AWAITING_DISPATCH: 'Paid · awaiting dispatch',
  COURIER_ASSIGNED: 'Courier assigned', AT_VENDOR_WASHING: 'At vendor · in care', OUT_FOR_DELIVERY: 'Out for delivery',
};
const orderProgress = [
  { status: 'PENDING_PAYMENT', label: 'Payment' },
  { status: 'PAID_AWAITING_DISPATCH', label: 'Dispatch' },
  { status: 'COURIER_ASSIGNED', label: 'Courier' },
  { status: 'PICKED_UP', label: 'Picked up' },
  { status: 'AT_VENDOR_WASHING', label: 'In care' },
  { status: 'READY_FOR_DELIVERY', label: 'Ready' },
  { status: 'OUT_FOR_DELIVERY', label: 'Returning' },
  { status: 'DELIVERED', label: 'Delivered' },
] as const;
const services = [
  { id: 'WASH_AND_FOLD', title: 'Wash & fold', detail: 'A fresh reset, sorted and folded.', icon: WashingMachine },
  { id: 'EXPRESS_6H', title: 'Express 6h', detail: 'Priority care, ready within six hours.', icon: Clock3 },
  { id: 'DRY_CLEANING', title: 'Dry cleaning', detail: 'Thoughtful care for the pieces you love.', icon: Sparkles },
  { id: 'DUVET_BEDDING', title: 'Duvet & bedding', detail: 'Fresh, clean comforters and linens.', icon: PackageCheck },
  { id: 'IRONING', title: 'Ironing', detail: 'Pressed, polished, ready to wear.', icon: Shirt },
  { id: 'IRONING_ONLY', title: 'Ironing only', detail: 'A crisp finish without a wash cycle.', icon: Check },
] as const;
type Persona = 'customer' | 'vendor' | 'courier';
type PortalUser = { full_name: string; role: string; approvalStatus?: string; verificationStatus?: string };
type Vendor = { id: string; business_name: string; address: string; distance_meters: number; latitude: number; longitude: number; capacityStatus?: 'OPEN' | 'BUSY' | 'CLOSED'; services: { service: string; priceKobo: number; turnaroundHours?: number }[] };
type Order = { id: string; status: string; payment_status?: string; payment_reconciliation_required?: boolean; subtotal_kobo?: number | string; delivery_fee_kobo?: number | string; total_kobo?: number | string; created_at?: string; pickup_address?: string; delivery_address?: string; pickup_latitude?: number; pickup_longitude?: number; delivery_latitude?: number; delivery_longitude?: number; vendor_latitude?: number; vendor_longitude?: number; deliveryOtp?: string | null; history?: { status: string; at: string }[]; vendor_accepted_at?: string | null; vendor_response_deadline?: string; items?: { service: string; quantity: number }[] };
type Job = Order & { business_name: string; vendor_latitude: number; vendor_longitude: number; pickup_latitude: number; pickup_longitude: number; delivery_latitude: number; delivery_longitude: number; assigned_to_me: boolean };
type Catalog = { business_name: string; capacityStatus: 'OPEN' | 'BUSY' | 'CLOSED'; operatingHours: Record<string, unknown>; payoutStatus: string; subaccountConfigured: boolean; services: { service: string; priceKobo: number }[] };
type LedgerEntry = { id: string; order_id: string | null; direction: 'CREDIT' | 'DEBIT'; amount_kobo: string; currency: string; reference: string; entry_type: string; created_at: string };
type Balance = { availableBalanceKobo: string; pendingEscrowKobo: string; totalPaidOutKobo: string; ledger: LedgerEntry[] };
type Point = { latitude: number; longitude: number };
async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'Something went wrong. Please try again.');
  return payload as T;
}

function MapPanel({
  center, vendors, orders, locations, activeZone, loading, onFocus, onLocate, onSelect,
}: {
  center: Point;
  vendors: Vendor[];
  orders: Order[];
  locations: Record<string, Point>;
  activeZone: string;
  loading: boolean;
  onFocus: (zone: (typeof corridorZones)[number]) => void;
  onLocate: () => void;
  onSelect: (id: string) => void;
}) {
  const project = (point: Point) => ({
    x: Math.max(25, Math.min(575, 35 + ((point.longitude - 7.35) / 0.43) * 540)),
    y: Math.max(25, Math.min(315, 315 - ((point.latitude - 8.45) / 0.67) * 285)),
  });
  const centerPosition = project(center);
  return <section className="live-map" aria-label="Live service area map">
    <div className="map-heading"><span><span className="eyebrow">LIVE SERVICE AREA</span><strong>Find care nearby</strong></span><span className="map-center">{activeZone}</span></div>
    <div className="map-zones">
      {corridorZones.map((zone) => <button key={zone.name} className={activeZone === zone.name ? 'active' : ''} onClick={() => onFocus(zone)}>{zone.name}</button>)}
      <button className="map-locate" onClick={onLocate}><LocateFixed size={13} /> Use my location</button>
    </div>
    <svg className="map-canvas" viewBox="0 0 600 340" role="img" aria-label={`Map focused on ${activeZone}; ${vendors.length} nearby laundry partners`}>
      <path className="map-road road-main" d="M-20 240C85 210 88 159 176 174s119 63 187 15 96-115 260-93" />
      <path className="map-road road-secondary" d="M65 20c55 80 96 87 132 154s102 86 122 186M424-10c-31 70-16 120 18 174s40 93 26 190" />
      <path className="map-road road-secondary" d="M-8 92c89 36 173 21 239-17s133-27 218 12 96 29 164 4" />
      {corridorZones.map((zone) => {
        const point = project(zone.point);
        return <g key={zone.name} className="map-zone-label" onClick={() => onFocus(zone)}>
          <circle cx={point.x} cy={point.y} r="4" />
          <text x={point.x + 8} y={point.y - 7}>{zone.name}</text>
        </g>;
      })}
      <circle className="map-focus-ring" cx={centerPosition.x} cy={centerPosition.y} r="19" />
      {orders.filter((order) => !['DELIVERED', 'CANCELLED'].includes(order.status) && order.pickup_latitude != null && order.pickup_longitude != null && order.delivery_latitude != null && order.delivery_longitude != null).map((order) => {
        const pickup = project({ latitude: order.pickup_latitude!, longitude: order.pickup_longitude! });
        const delivery = project({ latitude: order.delivery_latitude!, longitude: order.delivery_longitude! });
        const laundromat = order.vendor_latitude != null && order.vendor_longitude != null
          ? project({ latitude: order.vendor_latitude, longitude: order.vendor_longitude })
          : null;
        return <g key={`route-${order.id}`} className="map-order-route">
          <path d={laundromat
            ? `M${pickup.x},${pickup.y} L${laundromat.x},${laundromat.y} L${delivery.x},${delivery.y}`
            : `M${pickup.x},${pickup.y} L${delivery.x},${delivery.y}`} />
          <circle cx={pickup.x} cy={pickup.y} r="5" />
          <rect x={delivery.x - 4} y={delivery.y - 4} width="8" height="8" rx="2" />
          {laundromat && <path d={`M${laundromat.x},${laundromat.y - 5}l5,5-5,5-5-5z`} />}
        </g>;
      })}
      {vendors.map((item) => {
        const point = project({ latitude: item.latitude, longitude: item.longitude });
        return <g key={item.id} className="map-vendor-marker" role="button" tabIndex={0} aria-label={`Select ${item.business_name}`} onClick={() => onSelect(item.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect(item.id); }}>
          <circle cx={point.x} cy={point.y} r="10" />
          <text x={point.x} y={point.y + 3.5}>L</text>
          <title>{item.business_name} · {item.address}</title>
        </g>;
      })}
      {Object.entries(locations).filter(([orderId]) => orders.some((order) => order.id === orderId && !['DELIVERED', 'CANCELLED'].includes(order.status))).map(([orderId, point]) => {
        const position = project(point);
        return <g key={`courier-${orderId}`} className="map-courier-marker">
          <circle cx={position.x} cy={position.y} r="10" />
          <text x={position.x} y={position.y + 3.5}>C</text>
          <title>Live courier location</title>
        </g>;
      })}
    </svg>
    <div className="map-legend"><span><i className="legend-vendor" /> Laundry partner</span><span><i className="legend-courier" /> Live courier</span><span><i className="legend-route" /> Pickup / drop-off</span><small>{loading ? 'Updating partner locations…' : `${vendors.length} active partner${vendors.length === 1 ? '' : 's'} · ${center.latitude.toFixed(3)}, ${center.longitude.toFixed(3)}`}</small></div>
  </section>;
}

function naira(kobo: number) {
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(kobo / 100);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function portalStage(order: Order) {
  if (order.status === 'CREATED') return order.payment_status === 'PAID' ? 'PAID_AWAITING_DISPATCH' : 'PENDING_PAYMENT';
  if (order.status === 'DRIVER_ASSIGNED_FOR_PICKUP') return 'COURIER_ASSIGNED';
  if (order.status === 'AT_LAUNDROMAT' || order.status === 'PROCESSING') return 'AT_VENDOR_WASHING';
  if (order.status === 'DRIVER_ASSIGNED_FOR_DROPOFF') return 'OUT_FOR_DELIVERY';
  return order.status;
}

function orderPaymentLabel(order: Order) {
  if (order.payment_status === 'PENDING') return 'Payment pending';
  if (order.payment_status === 'FAILED') return 'Payment failed';
  if (order.payment_status === 'REFUNDED') return 'Refunded';
  if (order.status === 'DELIVERED') return 'Complete';
  if (order.status === 'CANCELLED') return 'Cancelled';
  return 'In progress';
}

export default function Workspace({ initialPersona = 'customer' }: { initialPersona?: Persona }) {
  const [persona] = useState<Persona>(initialPersona);
  const [token, setToken] = useState('');
  const [user, setUser] = useState<PortalUser | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [selectedVendor, setSelectedVendor] = useState('');
  const [vendorSearch, setVendorSearch] = useState('');
  const [vendorServiceFilter, setVendorServiceFilter] = useState('');
  const [selectedServices, setSelectedServices] = useState<string[]>(['WASH_AND_FOLD']);
  const [serviceQuantities, setServiceQuantities] = useState<Record<string, number>>({ WASH_AND_FOLD: 1 });
  const [paymentProvider, setPaymentProvider] = useState<'PAYSTACK' | 'FLUTTERWAVE'>('PAYSTACK');
  const [address, setAddress] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [pickupPoint, setPickupPoint] = useState(corridorZones[0].point);
  const [deliveryPoint, setDeliveryPoint] = useState(corridorZones[0].point);
  const [mapCenter, setMapCenter] = useState(corridorZones[0].point);
  const [activeZone, setActiveZone] = useState('Karu');
  const [vendorLoading, setVendorLoading] = useState(true);
  const [deliveryPricingLoading, setDeliveryPricingLoading] = useState(true);
  const [orders, setOrders] = useState<Order[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [vendorAlert, setVendorAlert] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [locations, setLocations] = useState<Record<string, { latitude: number; longitude: number }>>({});
  const [sharingLocation, setSharingLocation] = useState(false);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [catalogPrices, setCatalogPrices] = useState<Record<string, string>>({});
  const [operatingHoursValue, setOperatingHoursValue] = useState('{}');
  const [courierOnline, setCourierOnline] = useState(false);
  const [courierZone, setCourierZone] = useState(corridorZones[0].name);
  const [deliveryFeeKobo, setDeliveryFeeKobo] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLElement>(null);
  const vendor = vendors.find((item) => item.id === selectedVendor);
  const subtotal = useMemo(() => vendor?.services.filter((item) => selectedServices.includes(item.service)).reduce((sum, item) => sum + item.priceKobo * (serviceQuantities[item.service] ?? 1), 0) ?? 0, [vendor, selectedServices, serviceQuantities]);
  const visibleVendors = vendors.filter((item) => {
    const matchesSearch = `${item.business_name} ${item.address}`.toLowerCase().includes(vendorSearch.trim().toLowerCase());
    const matchesService = !vendorServiceFilter || item.services.some((service) => service.service === vendorServiceFilter);
    return matchesSearch && matchesService;
  });

  useEffect(() => {
    if (vendor) {
      const offered = new Set(vendor.services.map((item) => item.service));
      setSelectedServices((current) => current.filter((service) => offered.has(service)));
    } else if (!vendorLoading) {
      setSelectedServices([]);
    }
  }, [vendor, vendorLoading]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    const savedToken = localStorage.getItem('laundryMapToken');
    const savedUser = localStorage.getItem('laundryMapUser');
    if (savedToken) setToken(savedToken);
    if (savedUser) {
      try {
        setUser(JSON.parse(savedUser) as PortalUser);
      } catch {
        localStorage.removeItem('laundryMapUser');
      }
    }
    const params = new URLSearchParams(window.location.search);
    const pickup = params.get('pickup');
    const zone = corridorZones.find((item) => item.name === params.get('zone'));
    if (pickup) setAddress(pickup);
    if (zone) {
      setActiveZone(zone.name);
      setMapCenter(zone.point);
      setPickupPoint(zone.point);
      setDeliveryPoint(zone.point);
    }
  }, []);

  useEffect(() => {
    const onSessionExpired = () => {
      setToken('');
      setUser(null);
      setOrders([]);
      setJobs([]);
      setCatalog(null);
      setNotice('Your session expired. Sign in again to continue.');
    };
    window.addEventListener('laundry-map:session-expired', onSessionExpired);
    return () => window.removeEventListener('laundry-map:session-expired', onSessionExpired);
  }, []);

  useEffect(() => {
    try {
      getApiBaseUrl();
    } catch (error) {
      setVendorLoading(false);
      setNotice(error instanceof Error ? error.message : 'The API URL is not configured.');
      return;
    }
    const controller = new AbortController();
    setVendorLoading(true);
    fetchApi(`/api/vendors?latitude=${mapCenter.latitude}&longitude=${mapCenter.longitude}`, { signal: controller.signal }).then((response) => {
      if (!response.ok) throw new Error('Nearby partner request failed');
      return response.json();
    }).then((data: Vendor[]) => {
      setVendors(data);
      setSelectedVendor((current) => data.some((item) => item.id === current) ? current : data[0]?.id ?? '');
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setVendors([]);
      setSelectedVendor('');
      setNotice(error instanceof Error ? error.message : 'Unable to load nearby partners.');
    }).finally(() => {
      if (!controller.signal.aborted) setVendorLoading(false);
    });
    return () => controller.abort();
  }, [mapCenter]);

  useEffect(() => {
    fetchApi('/api/pricing').then(async (response) => {
      if (!response.ok) throw new Error('Unable to load current delivery pricing');
      const pricing = await response.json() as { deliveryFeeKobo: number };
      if (!Number.isSafeInteger(pricing.deliveryFeeKobo) || pricing.deliveryFeeKobo < 0) {
        throw new Error('The API returned invalid delivery pricing');
      }
      setDeliveryFeeKobo(pricing.deliveryFeeKobo);
    }).catch((error: unknown) => {
      setDeliveryFeeKobo(null);
      setNotice(error instanceof Error ? error.message : 'Unable to load current delivery pricing.');
    }).finally(() => setDeliveryPricingLoading(false));
  }, []);

  useEffect(() => {
    if (!token || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const reference = params.get('reference') ?? params.get('tx_ref');
    const transactionId = params.get('transaction_id');
    if (!reference || sessionStorage.getItem(`laundryMapVerified:${reference}`)) return;
    sessionStorage.setItem(`laundryMapVerified:${reference}`, 'pending');
    const query = transactionId ? `?transaction_id=${encodeURIComponent(transactionId)}` : '';
    request<{ status: string; reference: string }>(`/api/payments/verify/${encodeURIComponent(reference)}${query}`, token)
      .then((result) => {
        setNotice(result.status === 'confirmed'
          ? 'Payment verified by the server. A browser redirect alone is not proof; payment records update only after provider verification or a verified webhook.'
          : result.status === 'reconciliation_required'
            ? 'The payment details need operations review. Do not retry this payment.'
            : 'Payment verification is still pending. The verified provider webhook will update the order when confirmed.');
        sessionStorage.setItem(`laundryMapVerified:${reference}`, result.status);
        if (result.status === 'confirmed') {
          request<Order[]>('/api/orders', token).then(setOrders).catch((error: Error) => setNotice(error.message));
        }
      })
      .catch((error: unknown) => {
        sessionStorage.removeItem(`laundryMapVerified:${reference}`);
        setNotice(error instanceof Error
          ? `${error.message} Payment status will update when the provider webhook is verified.`
          : 'Payment verification is pending. The verified provider webhook remains authoritative.');
      });
  }, [token]);

  useEffect(() => {
    if (!token || !user) return;
    if (user.role === 'VENDOR' && user.approvalStatus === 'PENDING_APPROVAL') return;
    if (user.role === 'COURIER' && user.verificationStatus === 'PENDING_APPROVAL') return;
    let socketOrigin: string;
    try {
      socketOrigin = getSocketBaseUrl();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The API URL is not configured.');
      return;
    }
    const connection = io(socketOrigin, { auth: { token }, transports: ['websocket', 'polling'], withCredentials: true });
    connection.on('connect_error', () => setNotice('Live connection unavailable. Refresh to reconnect.'));
    connection.on('order:status', (event: { id: string; status?: string; paymentStatus?: string; paymentReconciliationRequired?: boolean }) => {
      setOrders((current) => current.map((order) => {
        if (order.id !== event.id) return order;
        const history = event.status && order.history?.at(-1)?.status !== event.status
          ? [...(order.history ?? []), { status: event.status, at: new Date().toISOString() }]
          : order.history;
        return { ...order, status: event.status ?? order.status, payment_status: event.paymentStatus ?? order.payment_status, payment_reconciliation_required: event.paymentReconciliationRequired ?? order.payment_reconciliation_required, history };
      }));
      if (event.status === 'CANCELLED') setVendorAlert(false);
      if (event.status) setJobs((current) => current.map((job) => job.id === event.id ? { ...job, status: event.status! } : job));
      setNotice(event.status ? statusLabels[event.status] ?? 'Order updated' : 'Payment confirmed');
    });
    connection.on('order:created', (order: Order) => {
      setOrders((current) => [order, ...current.filter((item) => item.id !== order.id)]);
      if (user.role === 'VENDOR') {
        setVendorAlert(true);
        try {
          const audio = new AudioContext();
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.frequency.value = 740;
          gain.gain.setValueAtTime(0.08, audio.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
          oscillator.connect(gain);
          gain.connect(audio.destination);
          oscillator.start();
          oscillator.stop(audio.currentTime + 0.35);
          oscillator.onended = () => void audio.close();
          void audio.resume().catch(() => setNotice('A new paid order is waiting. Enable audio for alerts.'));
        } catch { setNotice('A new paid order is waiting.'); }
      }
    });
    connection.on('vendor:accepted', (event: { id: string }) => {
      setOrders((current) => current.map((order) => order.id === event.id
        ? { ...order, vendor_accepted_at: new Date().toISOString() }
        : order));
      setNotice('Your laundry partner accepted the order.');
    });
    connection.on('dispatch:available', () => {
      if (user.role === 'COURIER') request<Job[]>('/api/courier/jobs', token).then(setJobs).catch((error: Error) => setNotice(error.message));
    });
    connection.on('driver:location', (event: { orderId: string; latitude: number; longitude: number }) => {
      setLocations((current) => ({ ...current, [event.orderId]: { latitude: event.latitude, longitude: event.longitude } }));
    });
    setSocket(connection);
    return () => { connection.disconnect(); setSocket(null); };
  }, [token, user]);

  useEffect(() => {
    if (!token || !user) return;
    if (user.role === 'VENDOR' && user.approvalStatus === 'PENDING_APPROVAL') return;
    if (user.role === 'COURIER' && user.verificationStatus === 'PENDING_APPROVAL') return;
    const refresh = () => {
      if (user.role === 'CUSTOMER') {
        request<Order[]>('/api/orders', token)
          .then((items) => setOrders((current) => items.map((order) => ({
            ...order,
            deliveryOtp: current.find((item) => item.id === order.id)?.deliveryOtp ?? order.deliveryOtp,
          }))))
          .catch((error: Error) => setNotice(error.message));
      } else if (user.role === 'VENDOR') {
        request<Order[]>('/api/vendor/orders', token).then(setOrders).catch((error: Error) => setNotice(error.message));
      } else if (user.role === 'COURIER') {
        request<Job[]>('/api/courier/jobs', token).then(setJobs).catch((error: Error) => setNotice(error.message));
      }
    };
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [token, user]);

  useEffect(() => {
    if (!token || !user) return;
    if (user.role === 'VENDOR' && user.approvalStatus === 'PENDING_APPROVAL') return;
    if (user.role === 'COURIER' && user.verificationStatus === 'PENDING_APPROVAL') return;
    if (user.role === 'CUSTOMER') request<Order[]>('/api/orders', token).then((items) => setOrders(items.map((order) => ({
      ...order,
      deliveryOtp: sessionStorage.getItem(`laundryMapOtp:${order.id}`) ?? order.deliveryOtp ?? undefined,
    })))).catch((error: Error) => setNotice(error.message));
    if (user.role === 'VENDOR') {
      request<Order[]>('/api/vendor/orders', token).then(setOrders).catch((error: Error) => setNotice(error.message));
      request<Catalog>('/api/vendor/catalog', token).then((value) => {
        setCatalog(value);
        setOperatingHoursValue(JSON.stringify(value.operatingHours ?? {}, null, 2));
      }).catch((error: Error) => setNotice(error.message));
      request<Balance>('/api/vendor/balance', token).then(setBalance).catch((error: Error) => setNotice(error.message));
    }
    if (user.role === 'COURIER') {
      request<Job[]>('/api/courier/jobs', token).then(setJobs).catch((error: Error) => setNotice(error.message));
      request<Balance>('/api/courier/balance', token).then(setBalance).catch((error: Error) => setNotice(error.message));
      request<{ availability_status: string; service_zone: string | null }>('/api/courier/status', token).then((status) => {
        setCourierOnline(status.availability_status === 'AVAILABLE');
        if (status.service_zone && corridorZones.some((zone) => zone.name === status.service_zone)) setCourierZone(status.service_zone);
      }).catch((error: Error) => setNotice(error.message));
    }
  }, [token, user]);

  useEffect(() => {
    if (!socket) return;
    orders.forEach((order) => socket.emit('order:subscribe', order.id));
  }, [socket, orders]);

  useEffect(() => {
    if (!sharingLocation || user?.role !== 'COURIER') return;
    const activeJobs = jobs.filter((job) => job.assigned_to_me && job.status !== 'DELIVERED');
    if (!navigator.geolocation) {
      setNotice('Location sharing is not available in this browser.');
      setSharingLocation(false);
      return;
    }
    let lastSentAt = 0;
    const watchId = navigator.geolocation.watchPosition((position) => {
      if (Date.now() - lastSentAt < 3000) return;
      lastSentAt = Date.now();
      (activeJobs.length ? activeJobs : [null]).forEach((job) => {
        request<{ ok: boolean }>('/api/courier/location', token, {
          method: 'POST',
          body: JSON.stringify({
            ...(job ? { orderId: job.id } : {}),
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          }),
        }).catch((error: Error) => setNotice(error.message));
      });
    }, (error) => {
      setNotice(`Location sharing stopped: ${error.message}`);
      setSharingLocation(false);
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
    return () => navigator.geolocation.clearWatch(watchId);
  }, [sharingLocation, token, user?.role, jobs]);

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      getApiBaseUrl();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The API URL is not configured.');
      setBusy(false);
      return;
    }
    const fields = new FormData(event.currentTarget);
    const body = authMode === 'register'
      ? { fullName: fields.get('name'), email: fields.get('email'), phone: fields.get('phone'), password: fields.get('password') }
      : { email: fields.get('email'), password: fields.get('password') };
    try {
      const result = await fetchApi(`/api/auth/${authMode === 'register' ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await result.json();
      if (!result.ok) throw new Error(data.error ?? 'Unable to sign in');
      if (data.user.role !== persona.toUpperCase()) throw new Error(`This account belongs to the ${data.user.role.toLowerCase()} workspace.`);
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('laundryMapToken', data.token);
      localStorage.setItem('laundryMapUser', JSON.stringify(data.user));
      setMenuOpen(false);
      setNotice(`Welcome${data.user.full_name ? `, ${data.user.full_name.split(' ')[0]}` : ''}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  async function placeOrder() {
    if (!token || !vendor || !address.trim() || !deliveryAddress.trim() || !selectedServices.length) return setNotice('Choose a service and add both pickup and delivery addresses first.');
    setBusy(true);
    try {
      const created = await request<Order>('/api/orders', token, {
        method: 'POST', body: JSON.stringify({
          vendorId: vendor.id, pickupAddress: address, pickupLatitude: pickupPoint.latitude, pickupLongitude: pickupPoint.longitude,
          deliveryAddress, deliveryLatitude: deliveryPoint.latitude, deliveryLongitude: deliveryPoint.longitude,
          items: selectedServices.map((service) => ({ service, quantity: serviceQuantities[service] ?? 1 })),
        }),
      });
      sessionStorage.setItem(`laundryMapOtp:${created.id}`, created.deliveryOtp ?? '');
      setOrders((current) => [created, ...current]);
      socket?.emit('order:subscribe', created.id);
      await redirectToCheckout(created.id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to place order');
    } finally {
      setBusy(false);
    }
  }

  async function redirectToCheckout(orderId: string) {
    const payment = await request<{ authorizationUrl: string }>('/api/payments/initialize', token, {
      method: 'POST',
      body: JSON.stringify({ orderId, provider: paymentProvider }),
    });
    window.location.assign(payment.authorizationUrl);
  }

  async function retryCheckout(orderId: string) {
    setBusy(true);
    try {
      await redirectToCheckout(orderId);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to restart checkout');
    } finally {
      setBusy(false);
    }
  }

  function locatePickup() {
    if (!navigator.geolocation) return setNotice('Location is not available in this browser.');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const point = { latitude: coords.latitude, longitude: coords.longitude };
      setPickupPoint(point);
      setMapCenter(point);
      setActiveZone('Your location');
      setNotice('Pickup coordinates updated.');
    }, (error) => setNotice(`Could not read your location: ${error.message}`), { enableHighAccuracy: true, timeout: 10000 });
  }

  function locateDelivery() {
    if (!navigator.geolocation) return setNotice('Location is not available in this browser.');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const point = { latitude: coords.latitude, longitude: coords.longitude };
      setDeliveryPoint(point);
      setMapCenter(point);
      setActiveZone('Your location');
      setNotice('Delivery coordinates updated.');
    }, (error) => setNotice(`Could not read your location: ${error.message}`), { enableHighAccuracy: true, timeout: 10000 });
  }

  function focusZone(zone: { name: string; point: Point }) {
    setActiveZone(zone.name);
    setMapCenter(zone.point);
    setPickupPoint(zone.point);
    setDeliveryPoint(zone.point);
  }

  function locateMap() {
    if (!navigator.geolocation) return setNotice('Location is not available in this browser.');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const point = { latitude: coords.latitude, longitude: coords.longitude };
      setMapCenter(point);
      setActiveZone('Your location');
      setNotice('Map centered on your location.');
    }, (error) => setNotice(`Could not read your location: ${error.message}`), { enableHighAccuracy: true, timeout: 10000 });
  }

  async function acceptJob(jobId: string) {
    try {
      const result = await request<{ id: string; status: string }>('/api/courier/jobs/' + jobId + '/accept', token, { method: 'POST' });
      setJobs((current) => current.map((job) => job.id === result.id ? { ...job, status: result.status, assigned_to_me: true } : job));
      setNotice('Dispatch accepted. Your pickup route is ready.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to accept job'); }
  }

  async function updateOrder(orderId: string, status: string) {
    try {
      const result = await request<Order>(`/api/orders/${orderId}/status`, token, { method: 'PATCH', body: JSON.stringify({ status }) });
      setOrders((current) => current.map((order) => order.id === orderId ? { ...order, ...result } : order));
      setJobs((current) => current.map((job) => job.id === orderId ? { ...job, status: result.status } : job));
      setNotice(statusLabels[status] ?? 'Order updated');
    } catch (error) {
      if (status === 'CANCELLED' && error instanceof Error && error.message.includes('operations-managed refund')) {
        try {
          const currentOrders = await request<Order[]>('/api/orders', token);
          setOrders(currentOrders);
          setNotice('Cancellation requested. The paid order remains active until Operations completes refund reconciliation.');
        } catch (refreshError) {
          setNotice(refreshError instanceof Error ? refreshError.message : 'Cancellation requires Operations refund reconciliation.');
        }
        return;
      }
      setNotice(error instanceof Error ? error.message : 'Unable to update order');
    }
  }

  async function acceptVendorOrder(orderId: string) {
    try {
      await request(`/api/vendor/orders/${orderId}/accept`, token, { method: 'POST' });
      setOrders((current) => current.map((order) => order.id === orderId ? { ...order, vendor_accepted_at: new Date().toISOString() } : order));
      setVendorAlert(false);
      setNotice('Order accepted. A courier can now claim pickup.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to accept order'); }
  }

  async function saveVendorPrice(service: string) {
    const priceNaira = Number(catalogPrices[service]);
    if (!Number.isFinite(priceNaira) || priceNaira <= 0) return setNotice('Enter a valid service price in naira.');
    try {
      await request(`/api/vendor/catalog/${service}`, token, { method: 'PUT', body: JSON.stringify({ priceNaira }) });
      const updated = await request<Catalog>('/api/vendor/catalog', token);
      setCatalog(updated);
      setNotice(`${serviceLabels[service]} price saved.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to save service price.'); }
  }

  async function saveOperatingHours() {
    try {
      const operatingHours: unknown = JSON.parse(operatingHoursValue);
      if (!isRecord(operatingHours)) {
        throw new Error('Operating hours must be a JSON object.');
      }
      await request('/api/vendor/status', token, { method: 'PATCH', body: JSON.stringify({ operatingHours }) });
      setCatalog((current) => current ? { ...current, operatingHours } : current);
      setNotice('Operating hours saved.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to save operating hours.');
    }
  }

  async function removeVendorService(service: string) {
    try {
      await request(`/api/vendor/catalog/${service}`, token, { method: 'DELETE' });
      setCatalog((current) => current ? { ...current, services: current.services.filter((item) => item.service !== service) } : current);
      setNotice(`${serviceLabels[service]} removed from your service list.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to remove service.'); }
  }

  async function updateVendorCapacity(capacityStatus: 'OPEN' | 'BUSY' | 'CLOSED') {
    try {
      const updated = await request<{ capacity_status?: string; capacityStatus?: Catalog['capacityStatus'] }>('/api/vendor/status', token, {
        method: 'PATCH', body: JSON.stringify({ capacityStatus }),
      });
      setCatalog((current) => current ? { ...current, capacityStatus: updated.capacityStatus ?? updated.capacity_status as Catalog['capacityStatus'] } : current);
      setNotice(`Storefront is now ${capacityStatus.toLowerCase()}.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to update storefront status.'); }
  }

  async function updateCourierAvailability(available: boolean) {
    try {
      await request('/api/courier/status', token, {
        method: 'PATCH', body: JSON.stringify({ availabilityStatus: available ? 'AVAILABLE' : 'OFFLINE' }),
      });
      setCourierOnline(available);
      setNotice(available ? 'You are online and can receive dispatches.' : 'You are offline.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to update courier availability.'); }
  }

  async function updateCourierZone(serviceZone: string) {
    try {
      await request('/api/courier/status', token, {
        method: 'PATCH', body: JSON.stringify({ serviceZone }),
      });
      setCourierZone(serviceZone);
      setNotice(`Service zone updated to ${serviceZone}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update service zone.');
    }
  }

  async function reportDispute(orderId: string) {
    const reason = window.prompt('Briefly describe the issue with this order:')?.trim();
    if (!reason) return;
    try {
      await request(`/api/orders/${orderId}/disputes`, token, { method: 'POST', body: JSON.stringify({ reason }) });
      setNotice('Your dispute has been sent to operations.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to submit dispute.'); }
  }

  async function completeJob(jobId: string, otp: string) {
    try {
      const result = await request<{ id: string }>('/api/courier/jobs/' + jobId + '/complete', token, { method: 'POST', body: JSON.stringify({ otp }) });
      setJobs((current) => current.filter((job) => job.id !== result.id));
      setNotice('Delivery confirmed. Thank you.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to confirm delivery'); }
  }

  const activeWorkspace = user?.role === 'CUSTOMER'
    ? '/portal/customer'
    : user?.role === 'VENDOR'
      ? '/portal/vendor'
      : user?.role === 'COURIER'
        ? '/portal/courier'
        : '/portal/admin';
  const registrationPending = user?.role === 'VENDOR'
    ? user.approvalStatus === 'PENDING_APPROVAL'
    : user?.role === 'COURIER' && user.verificationStatus === 'PENDING_APPROVAL';

  return (
    <main className="app-shell">
      <header className="topbar" ref={menuRef}>
        <Brand href="/" />
        <div className="topbar-actions">
          <label className="location-chip corridor-selector"><MapPin size={15} /><span className="visually-hidden">Service corridor zone</span><select
            aria-label="Service corridor zone"
            value={corridorZones.some((zone) => zone.name === activeZone) ? activeZone : 'Karu'}
            onChange={(event) => {
              const zone = corridorZones.find((item) => item.name === event.target.value);
              if (zone) focusZone(zone);
            }}
          >{corridorZones.map((zone) => <option key={zone.name} value={zone.name}>{zone.name}</option>)}</select><span className="live-dot" /></label>
          <button
            className="account-button menu-toggle"
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="account-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >Menu / Account</button>
          <nav id="account-menu" className="menu-dropdown z-50" aria-label="Account menu" role="menu" hidden={!menuOpen}>
            {user ? <>
              <div className="menu-account-summary">
                <strong>{user.full_name}</strong>
                <span className="menu-role-badge">{registrationPending ? 'Awaiting approval' : user.role}</span>
              </div>
              <a role="menuitem" href={activeWorkspace} onClick={() => setMenuOpen(false)}>Open {user.role.toLowerCase()} workspace</a>
              <button role="menuitem" type="button" onClick={() => {
                void fetchApi('/api/auth/logout', { method: 'POST' });
                localStorage.removeItem('laundryMapToken');
                localStorage.removeItem('laundryMapUser');
                localStorage.removeItem('laundryMapAdminToken');
                setToken('');
                setUser(null);
                setOrders([]);
                setJobs([]);
                setCatalog(null);
                setVendorAlert(false);
                setMenuOpen(false);
              }}><LogOut size={15} /> Sign out</button>
            </> : <>
                    <a role="menuitem" href="/portal/customer" onClick={() => setMenuOpen(false)}>Customer Portal</a>
                    <a role="menuitem" href="/portal/vendor" onClick={() => setMenuOpen(false)}>Vendor Partner Portal</a>
                    <a role="menuitem" href="/portal/courier" onClick={() => setMenuOpen(false)}>Courier Portal</a>
                    <a role="menuitem" href="/portal/admin" onClick={() => setMenuOpen(false)}>Operations Admin</a>
              <a role="menuitem" href="/login" onClick={() => setMenuOpen(false)}><LogIn size={15} /> Sign In / Create Account</a>
            </>}
          </nav>
        </div>
      </header>

      <section className="portal-title">
        <span className="eyebrow">{persona === 'customer' ? 'CUSTOMER PORTAL' : persona === 'vendor' ? 'VENDOR OPERATIONS' : 'COURIER DISPATCH'}</span>
        <h1>{persona === 'customer' ? 'Your laundry, in motion.' : persona === 'vendor' ? 'Your operations, in view.' : 'Your next route, ready.'}</h1>
      </section>

      {persona === 'customer' && user?.role === 'CUSTOMER' && <label className="field-label payment-provider-control" htmlFor="payment-provider">Payment provider <select id="payment-provider" value={paymentProvider} onChange={(event) => setPaymentProvider(event.target.value as 'PAYSTACK' | 'FLUTTERWAVE')}><option value="PAYSTACK">Paystack</option><option value="FLUTTERWAVE">Flutterwave</option></select></label>}
      {persona === 'customer' && user?.role === 'CUSTOMER' && orders.filter((order) => order.status === 'CREATED' && order.payment_status === 'FAILED' && !order.payment_reconciliation_required).map((order) => <button className="text-button" key={`retry-${order.id}`} disabled={busy} onClick={() => void retryCheckout(order.id)}>Retry payment for order <span className="order-id">#{order.id.slice(0, 8)}</span></button>)}
      {persona === 'customer' && orders.filter((order) => ['CREATED', 'DRIVER_ASSIGNED_FOR_PICKUP'].includes(order.status)).map((order) => order.payment_reconciliation_required
        ? <p className="cancellation-pending" key={`cancel-${order.id}`} role="status">Order <span className="order-id">#{order.id.slice(0, 8)}</span> cancellation is awaiting Operations refund reconciliation.</p>
        : <button className="text-button" key={`cancel-${order.id}`} onClick={() => updateOrder(order.id, 'CANCELLED')}>{order.payment_status === 'PAID' ? 'Request cancellation & refund review' : 'Cancel order'} <span className="order-id">#{order.id.slice(0, 8)}</span>{order.payment_status === 'PAID' && <small>Paid cancellation requires Operations refund reconciliation.</small>}</button>)}

      {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss message">×</button></div>}

      <div className="workspace">
        <section className="main-column">
          {persona === 'customer' && <>
            <div className="section-heading" id="services"><div><span className="eyebrow">A GOOD PLACE TO START</span><h2>Choose your care</h2></div><span className="section-index">01 / SERVICE TIERS</span></div>
            <div className="service-list">{services.map(({ id, title, detail, icon: Icon }) => {
              const price = vendor?.services.find((entry) => entry.service === id)?.priceKobo;
              const selected = selectedServices.includes(id);
              return <div key={id} className={`service-row ${selected ? 'selected' : ''}`}>
                <button type="button" className="service-choice" disabled={price == null} aria-pressed={selected} onClick={() => setSelectedServices((current) => selected ? current.filter((item) => item !== id) : [...current, id])}>
                  <span className="service-icon"><Icon size={20} /></span><span className="service-copy"><strong>{title}</strong><small>{detail}</small></span>
                  <span className="service-price">{price != null ? `${naira(price)} / item` : vendorLoading ? 'Loading' : !vendor ? 'Select a partner' : 'Not offered'}</span>
                  <span className={`check-mark ${selected ? 'checked' : ''}`}>{selected && <Check size={14} />}</span>
                </button>
                {selected && <label className="service-quantity">Qty<input aria-label={`${title} quantity`} type="number" min="1" max="100" step="1" value={serviceQuantities[id] ?? 1} onChange={(event) => {
                  const quantity = Math.min(100, Math.max(1, Number(event.target.value) || 1));
                  setServiceQuantities((current) => ({ ...current, [id]: quantity }));
                }} /></label>}
              </div>;
            })}</div>

            <div className="section-heading partner-heading"><div><span className="eyebrow">NEAR YOU</span><h2>Local laundry partners</h2></div><span className="section-index">{visibleVendors.length.toString().padStart(2, '0')} IN RANGE</span></div>
            <div className="partner-filters"><label className="visually-hidden" htmlFor="partner-search">Search laundry partners</label><input id="partner-search" type="search" value={vendorSearch} onChange={(event) => setVendorSearch(event.target.value)} placeholder="Search by name or area" /><label className="visually-hidden" htmlFor="partner-service">Filter by service</label><select id="partner-service" value={vendorServiceFilter} onChange={(event) => setVendorServiceFilter(event.target.value)}><option value="">All services</option>{services.map((service) => <option key={service.id} value={service.id}>{service.title}</option>)}</select></div>
            <MapPanel center={mapCenter} vendors={visibleVendors} orders={orders} locations={locations} activeZone={activeZone} loading={vendorLoading} onFocus={focusZone} onLocate={locateMap} onSelect={(id) => { setSelectedVendor(id); document.getElementById('booking-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} />
            <div className="partner-list">{visibleVendors.map((item, index) => <button key={item.id} className={`partner-row ${selectedVendor === item.id ? 'chosen' : ''}`} onClick={() => setSelectedVendor(item.id)}><span className={`partner-number tone-${index % 3}`}>0{index + 1}</span><span className="partner-name"><strong>{item.business_name}</strong><small>{item.address}</small></span><span className="partner-rating"><strong>{item.services[0]?.priceKobo != null ? naira(item.services[0].priceKobo) : 'Pricing unavailable'}</strong><small>{serviceLabels[item.services[0]?.service] ?? 'Service pricing'} · {item.services[0]?.turnaroundHours != null ? `${item.services[0].turnaroundHours}h typical` : 'Turnaround by partner'}</small></span><span className="partner-distance">{(Number(item.distance_meters) / 1000).toFixed(1)} km</span><ArrowUpRight size={16} /></button>)}{vendorLoading && <p className="empty-note">Loading live partner directory…</p>}{!vendorLoading && visibleVendors.length === 0 && <p className="empty-note">No active partners are available in this area right now.</p>}</div>

            <div className="section-heading order-heading"><div><span className="eyebrow">IN GOOD HANDS</span><h2>Your orders</h2></div>{socket?.connected && <span className="connection-state"><span className="live-dot" /> LIVE</span>}</div>
            {orders.length ? <div className="order-list">{orders.map((order) => {
              const currentStage = orderProgress.findIndex((stage) => stage.status === portalStage(order));
              const subtotalKobo = Number(order.subtotal_kobo);
              const deliveryFeeKobo = Number(order.delivery_fee_kobo);
              const totalKobo = Number(order.total_kobo);
              return <article className="order-row" key={order.id}>
                <span className="order-symbol"><PackageCheck size={18} /></span>
                <span className="order-info">
                  <strong>{order.items?.map((item) => `${item.quantity} × ${serviceLabels[item.service]}`).join(', ') || 'Laundry order'}</strong>
                  <small><span className="order-id">#{order.id.slice(0, 8)}</span> · {statusLabels[portalStage(order)] ?? order.status}</small>
                  {order.deliveryOtp && order.status !== 'DELIVERED' && <div className="delivery-otp-card" aria-label="Six-digit delivery code">
                    <small>SHOW YOUR COURIER</small>
                    <strong>{order.deliveryOtp.split('').map((digit, index) => <span key={`${index}-${digit}`}>{digit}</span>)}</strong>
                    <small>Keep this code private until your laundry arrives.</small>
                  </div>}
                  {order.status === 'CANCELLED' ? <span className="cancelled-progress">Order cancelled</span> : <div className="order-progress" aria-label="Order progress">
                    {orderProgress.map((stage, index) => <span className={index < currentStage ? 'complete' : index === currentStage ? 'current' : ''} aria-current={index === currentStage ? 'step' : undefined} key={stage.status}>
                      <i />{stage.label}
                    </span>)}
                  </div>}
                  {Number.isFinite(subtotalKobo) && Number.isFinite(deliveryFeeKobo) && Number.isFinite(totalKobo) && <div className="order-cost-breakdown" aria-label="Order price breakdown">
                    <span>Care subtotal <strong className="ngn">{naira(subtotalKobo)}</strong></span>
                    <span>Pickup and delivery <strong className="ngn">{naira(deliveryFeeKobo)}</strong></span>
                    <span>Total <strong className="ngn">{naira(totalKobo)}</strong></span>
                  </div>}
                  {locations[order.id] && <a className="live-location" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${locations[order.id].latitude},${locations[order.id].longitude}`}><span className="live-dot" /> Courier location · view map</a>}
                  {order.history?.length ? <div className="order-history">{order.history.map((entry, index) => <span className={entry.status === order.status ? 'history-step current' : 'history-step'} key={`${entry.status}-${index}`}><i />{statusLabels[entry.status] ?? entry.status}<small>{new Date(entry.at).toLocaleString('en-NG', { dateStyle: 'short', timeStyle: 'short' })}</small></span>)}</div> : null}
                </span>
                <span className="order-customer-actions">
                  <span className="status-pill">{orderPaymentLabel(order)}</span>
                  {user?.role === 'CUSTOMER' && <button className="text-button" onClick={() => void reportDispute(order.id)}>Report an issue</button>}
                </span>
              </article>;
            })}</div> : <p className="empty-note">Your next fresh start will show up here.</p>}
          </>}

          {persona === 'vendor' && <>
            <div className="section-heading"><div><span className="eyebrow">PARTNER WORKSPACE</span><h2>Incoming orders</h2></div><span className="section-index">ACCEPT WITHIN 02:00</span></div>
            <p className="intro-note">New pickup requests appear here in real time. Order acceptance is time-bound so customers can keep moving.</p>
            {user?.role === 'VENDOR' && user.approvalStatus === 'PENDING_APPROVAL' && <section className="access-prompt" role="status"><h3>Partner application received</h3><p>Your business details are saved. Operations will approve the vendor account before orders and catalog tools become available.</p></section>}
            {user?.role === 'VENDOR' && catalog && <section className="vendor-catalog">
              <h3>{catalog.business_name} · Storefront</h3>
              <label>Capacity status<select aria-label="Storefront capacity status" value={catalog.capacityStatus} onChange={(event) => void updateVendorCapacity(event.target.value as Catalog['capacityStatus'])}>
                <option value="OPEN">Open · accepting orders</option><option value="BUSY">Busy · limited capacity</option><option value="CLOSED">Closed · pause orders</option>
              </select></label>
              <h4>Service rates · NGN</h4>
              {services.map((service) => {
                const current = catalog.services.find((item) => item.service === service.id);
                return <div className="vendor-rate" key={service.id}>
                  <label>{service.title}<span>₦</span><input aria-label={`${service.title} rate in naira`} type="number" min="0.01" step="0.01" placeholder={current ? String(current.priceKobo / 100) : 'Set rate'} value={catalogPrices[service.id] ?? ''} onChange={(event) => setCatalogPrices((values) => ({ ...values, [service.id]: event.target.value }))} /></label>
                  {current ? <button onClick={() => void removeVendorService(service.id)}>Remove</button> : null}
                  <button onClick={() => void saveVendorPrice(service.id)}>Save</button>
                </div>;
              })}
              <div className="vendor-hours-editor">
                <label>Operating hours JSON<textarea aria-label="Vendor operating hours JSON" rows={5} value={operatingHoursValue} onChange={(event) => setOperatingHoursValue(event.target.value)} /></label>
                <button className="secondary-button" onClick={() => void saveOperatingHours()}>Save operating hours</button>
              </div>
              <p className="payout-status">Payout status: <strong>{catalog.payoutStatus}</strong> · Paystack subaccount {catalog.subaccountConfigured ? 'configured' : 'not configured'}</p>
              {balance && <div className="vendor-balance"><strong>Payout & escrow</strong><span>Available · <b className="ngn">{naira(Number(balance.availableBalanceKobo))}</b></span><span>Pending · <b className="ngn">{naira(Number(balance.pendingEscrowKobo))}</b></span><span>Paid out · <b className="ngn">{naira(Number(balance.totalPaidOutKobo))}</b></span><BalanceLedger entries={balance.ledger} /></div>}
            </section>}
            {user?.role === 'VENDOR' && vendorAlert && <p className="vendor-alert" role="status">A paid order is waiting for your response.</p>}
            {user?.role === 'VENDOR' ? orders.map((order) => <VendorOrder key={order.id} order={order} onAccept={acceptVendorOrder} onUpdate={updateOrder} />) : <AccountPrompt persona="vendor" />}
          </>}

          {persona === 'courier' && <>
            <div className="section-heading"><div><span className="eyebrow">DISPATCH BOARD</span><h2>Routes ready to run</h2></div><span className="section-index">KARU · MARARABA</span></div>
            <p className="intro-note">Each job includes both legs: collect from the customer, then return clean laundry to their door.</p>
            {user?.role === 'COURIER' && user.verificationStatus === 'PENDING_APPROVAL' && <section className="access-prompt" role="status"><h3>Courier application received</h3><p>Your vehicle and service zone are saved. Operations will verify your account before dispatches become available.</p></section>}
            {user?.role === 'COURIER' && user.verificationStatus !== 'PENDING_APPROVAL' && <>
              <div className="courier-controls">
                <button className="secondary-button" onClick={() => void updateCourierAvailability(!courierOnline)}>{courierOnline ? 'Go offline' : 'Go online'}</button>
                <button className={sharingLocation ? 'secondary-button location-sharing' : 'secondary-button'} onClick={() => setSharingLocation((value) => !value)}><LocateFixed size={15} />{sharingLocation ? 'Stop sharing location' : 'Share live location'}</button>
                <label className="courier-zone-control">Service zone<select aria-label="Courier service zone" value={courierZone} onChange={(event) => void updateCourierZone(event.target.value)}>{corridorZones.map((zone) => <option key={zone.name} value={zone.name}>{zone.name}</option>)}</select></label>
              </div>
              {balance && <section className="vendor-balance courier-balance"><strong>Earnings & escrow</strong><span>Available · <b className="ngn">{naira(Number(balance.availableBalanceKobo))}</b></span><span>Pending · <b className="ngn">{naira(Number(balance.pendingEscrowKobo))}</b></span><span>Paid out · <b className="ngn">{naira(Number(balance.totalPaidOutKobo))}</b></span><BalanceLedger entries={balance.ledger} /></section>}
            </>}
            {user?.role === 'COURIER' ? jobs.map((job) => {
              const isReturnLeg = ['READY_FOR_DELIVERY', 'DRIVER_ASSIGNED_FOR_DROPOFF'].includes(job.status);
              const origin = isReturnLeg ? `${job.vendor_latitude},${job.vendor_longitude}` : `${job.pickup_latitude},${job.pickup_longitude}`;
              const destination = isReturnLeg ? `${job.delivery_latitude},${job.delivery_longitude}` : `${job.vendor_latitude},${job.vendor_longitude}`;
              return <article className="dispatch-card" key={job.id}><div className="dispatch-top"><span className="eyebrow">{job.assigned_to_me ? statusLabels[job.status] : 'PICKUP + RETURN'}</span><span className="status-pill">PAID</span></div><h3>{job.business_name}</h3><div className="route-line"><div><span className="route-dot pickup" /><span><small>LEG 1 · PICKUP</small><strong>{job.pickup_address}</strong></span></div><span className="route-connector" /><div><span className="route-dot delivery" /><span><small>LEG 2 · DELIVERY</small><strong>{job.delivery_address}</strong></span></div></div><div className="dispatch-actions"><a className="secondary-button" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}`}><MapPin size={15} /> Open current leg</a>{!job.assigned_to_me ? <button className="solid-button" onClick={() => acceptJob(job.id)}>Accept dispatch <ArrowUpRight size={15} /></button> : job.status === 'DRIVER_ASSIGNED_FOR_PICKUP' ? <button className="solid-button" onClick={() => updateOrder(job.id, 'PICKED_UP')}>Confirm pickup <ArrowUpRight size={15} /></button> : job.status === 'PICKED_UP' ? <button className="solid-button" onClick={() => updateOrder(job.id, 'AT_LAUNDROMAT')}>Arrived at partner <ArrowUpRight size={15} /></button> : job.status === 'READY_FOR_DELIVERY' ? <button className="solid-button" onClick={() => updateOrder(job.id, 'DRIVER_ASSIGNED_FOR_DROPOFF')}>Start return leg <ArrowUpRight size={15} /></button> : job.status === 'DRIVER_ASSIGNED_FOR_DROPOFF' ? <DeliveryConfirm onConfirm={(otp) => completeJob(job.id, otp)} /> : null}</div></article>;
            }) : <AccountPrompt persona="courier" />}
            {user?.role === 'COURIER' && jobs.length === 0 && <p className="empty-note">No paid dispatches are waiting right now.</p>}
          </>}
        </section>

        <aside className="side-column">
          {persona === 'customer' ? <div className="booking-panel" id="booking-panel">
            <div className="panel-topline"><span>YOUR PICKUP</span><LocateFixed size={16} /></div>
            <h3>A little less<br />on your list.</h3>
            <label className="field-label" htmlFor="pickup">Pickup address</label>
            <textarea id="pickup" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Street, estate, or landmark" rows={2} />
            <div className="address-hint"><MapPin size={13} /><span>{activeZone}</span><button type="button" className="text-button" onClick={locatePickup}>Use my location</button></div>
            <label className="field-label" htmlFor="delivery">Delivery address</label>
            <textarea id="delivery" value={deliveryAddress} onChange={(event) => setDeliveryAddress(event.target.value)} placeholder="Street, estate, or landmark" rows={2} />
            <div className="address-hint"><MapPin size={13} /><span>{activeZone}</span><button type="button" className="text-button" onClick={locateDelivery}>Use my location</button></div>
            <div className="order-preview" aria-live="polite">
              <span className="eyebrow">ORDER PREVIEW</span>
              <strong>{vendor?.business_name ?? 'Choose a nearby partner'}</strong>
              <small>{selectedServices.length ? selectedServices.map((id) => `${serviceQuantities[id] ?? 1} × ${serviceLabels[id]}`).join(' · ') : 'Select a service tier'}</small>
            </div>
            <div className="summary-line"><span>Care subtotal</span><strong>{subtotal ? naira(subtotal) : 'Choose care'}</strong></div>
            <div className="summary-line"><span>Pickup + delivery · NGN</span><strong>{deliveryFeeKobo == null ? deliveryPricingLoading ? 'Loading' : 'Unavailable' : naira(deliveryFeeKobo)}</strong></div>
            <div className="summary-line"><span>Estimated total</span><strong>{deliveryFeeKobo == null ? deliveryPricingLoading ? 'Loading' : 'Unavailable' : naira(subtotal + deliveryFeeKobo)}</strong></div>
            {!user ? <a className="solid-button wide" href="/register">Create your account<ArrowUpRight size={16} /></a> : <button className="solid-button wide" onClick={placeOrder} disabled={busy || deliveryFeeKobo == null || !vendor || !vendors.length || !selectedServices.length}>{busy ? 'Preparing checkout…' : 'Continue to payment'}<ArrowUpRight size={16} /></button>}
            <p className="secure-note">Secure Paystack or Flutterwave checkout · NGN · verified webhook confirmation</p>
          </div> : <div className="service-note"><span className="service-note-icon"><Clock3 size={18} /></span><span className="eyebrow">LOCAL, HUMAN, ON TIME</span><p>{persona === 'vendor' ? 'A calm, clear queue for the work that keeps your neighborhood moving.' : 'Good routes start with a clear handoff. Accept a dispatch and keep both legs in view.'}</p><span className="note-rule" /><small>NASARAWA STATE<br />ABUJA PILOT CORRIDOR</small></div>}

          {!user ? <div className="auth-panel" id="portal-auth"><div className="auth-heading"><span className="eyebrow">YOUR ACCOUNT</span><h3>{authMode === 'login' ? 'Welcome back.' : 'Let’s get started.'}</h3></div><form onSubmit={submitAuth} className="auth-form">{persona === 'customer' && authMode === 'register' && <label>Full name<input name="name" autoComplete="name" minLength={2} required /></label>}<label>Email address<input name="email" type="email" autoComplete="email" required /></label>{persona === 'customer' && authMode === 'register' && <label>Nigerian mobile<input name="phone" type="tel" placeholder="+2348012345678" pattern="\+234[0-9]{10}" required /></label>}<label>Password<input name="password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} minLength={persona === 'customer' && authMode === 'register' ? 12 : 1} required /></label><button className="solid-button wide" disabled={busy}>{busy ? 'Please wait…' : authMode === 'login' ? 'Sign in' : 'Create customer account'}<ArrowUpRight size={15} /></button></form>{persona === 'customer' && <button className="text-button" onClick={() => setAuthMode((mode) => mode === 'login' ? 'register' : 'login')}>{authMode === 'login' ? 'New to Laundry Map? Create an account' : 'Already registered? Sign in'}</button>}{persona !== 'customer' && <p className="secure-note">Partner accounts are provisioned by Laundry Map operations.</p>}</div> : <div className="signed-in"><span className="signed-check"><Check size={16} /></span><span><small>SIGNED IN AS</small><strong>{user.full_name}</strong></span></div>}

          <div className="area-note"><span className="area-pin"><MapPin size={15} /></span><div><strong>Made for your neighborhood</strong><p>Serving Karu, Mararaba, and the communities in between.</p><a href="https://maps.google.com/?q=8.9912,7.6031" target="_blank" rel="noreferrer">View service area <ArrowUpRight size={13} /></a></div></div>
        </aside>
      </div>

      <footer className="footer"><Brand href="#home" className="brand footer-brand" /><span>Clean clothes. Lighter days.</span><span>NASARAWA · NIGERIA</span></footer>
    </main>
  );
}

function VendorOrder({ order, onAccept, onUpdate }: { order: Order; onAccept: (id: string) => Promise<void>; onUpdate: (id: string, status: string) => Promise<void> }) {
  const [seconds, setSeconds] = useState(120);
  useEffect(() => {
    const deadline = new Date(order.vendor_response_deadline ?? (new Date(order.created_at ?? Date.now()).getTime() + 120_000)).getTime();
    const tick = () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [order.created_at]);
  const nextStatus = order.status === 'AT_LAUNDROMAT' ? 'PROCESSING' : order.status === 'PROCESSING' ? 'READY_FOR_DELIVERY' : null;
  return <article className="vendor-order"><div className="dispatch-top"><span className="eyebrow order-id">ORDER {order.id.slice(0, 8).toUpperCase()}</span>{!order.vendor_accepted_at ? <span className={`timer ${seconds < 30 ? 'urgent' : ''}`}><Clock3 size={14} /> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span> : <span className="status-pill">ACCEPTED</span>}</div><h3>{order.items?.map((item) => `${item.quantity} × ${serviceLabels[item.service]}`).join(', ') || statusLabels[order.status]}</h3><p className="vendor-order-meta">{order.pickup_address ?? 'Customer pickup requested'} · {statusLabels[order.status]}</p>{order.status === 'CREATED' && !order.vendor_accepted_at && <button className="solid-button" disabled={seconds === 0} onClick={() => onAccept(order.id)}>{seconds === 0 ? 'Acceptance window closed' : 'Accept order'}<ArrowUpRight size={15} /></button>}{nextStatus && <button className="solid-button" onClick={() => onUpdate(order.id, nextStatus)}>{nextStatus === 'PROCESSING' ? 'Start care' : 'Ready for delivery'}<ArrowUpRight size={15} /></button>}</article>;
}

function DeliveryConfirm({ onConfirm }: { onConfirm: (otp: string) => Promise<void> }) {
  const [otp, setOtp] = useState('');
  return <form className="delivery-confirm" onSubmit={(event) => { event.preventDefault(); void onConfirm(otp); }}><input aria-label="Customer delivery code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" placeholder="6-digit code" value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))} required /><button className="solid-button" type="submit" disabled={otp.length !== 6}>Confirm delivery <Check size={15} /></button></form>;
}

function BalanceLedger({ entries }: { entries: LedgerEntry[] }) {
  return <details className="balance-ledger">
    <summary>Recent transactions ({entries.length})</summary>
    {entries.length ? <ul>{entries.map((entry) => <li key={entry.id}>
      <span>{entry.entry_type.replace(/_/g, ' ')} · {entry.direction.toLowerCase()}</span>
      <strong className="ngn">{naira(Number(entry.amount_kobo))}</strong>
      <small>{new Date(entry.created_at).toLocaleString('en-NG', { dateStyle: 'short', timeStyle: 'short' })}</small>
    </li>)}</ul> : <p className="empty-note">No ledger transactions yet.</p>}
  </details>;
}

function AccountPrompt({ persona }: { persona: string }) {
  return <div className="access-prompt"><span className="service-note-icon"><LogIn size={18} /></span><h3>Sign in to your {persona} workspace.</h3><p>Partner and courier accounts are verified by our operations team.</p><a className="secondary-button" href="#portal-auth">Continue to {persona} sign in <ArrowUpRight size={15} /></a></div>;
}