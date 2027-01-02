'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, Check, X, Ban, Store, Car, MapPin, Plus, Wifi } from 'lucide-react';

type Tab = 'companies' | 'drivers' | 'points' | 'wifi';
const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'À traiter', cls: 'bg-amber-100 text-amber-800' },
  verified: { label: 'Validée', cls: 'bg-emerald-100 text-emerald-800' },
  approved: { label: 'Validé', cls: 'bg-emerald-100 text-emerald-800' },
  active: { label: 'Actif', cls: 'bg-emerald-100 text-emerald-800' },
  inactive: { label: 'Inactif', cls: 'bg-slate-200 text-slate-700' },
  rejected: { label: 'Refusée', cls: 'bg-red-100 text-red-800' },
  suspended: { label: 'Suspendue', cls: 'bg-red-100 text-red-800' },
};
const badge = (s: string) => { const x = STATUS[String(s || '').toLowerCase()] || { label: s, cls: 'bg-slate-100 text-slate-700' }; return <Badge className={x.cls}>{x.label}</Badge>; };

/** Validation MonPays : entreprises, chauffeurs de taxi et points CashPay de la juridiction. */
export default function SuperAgentMonPays() {
  const [tab, setTab] = useState<Tab>('companies');
  const [data, setData] = useState<{ companies: any[]; drivers: any[]; points: any[]; hotspots: any[] }>({ companies: [], drivers: [], points: [], hotspots: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [driver, setDriver] = useState({ phone: '', fullName: '', vehicleModel: '', vehicleColor: '', plate: '', licenseNumber: '', idNumber: '' });
  const [point, setPoint] = useState({ kind: 'agent', name: '', province: '', commune: '', city: '', address: '', phone: '', openingHours: '', latitude: '', longitude: '', country: '' });

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await fetch('/api/v1/management/monpays', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'Chargement impossible.');
      setData({ companies: j.companies || [], drivers: j.drivers || [], points: j.points || [], hotspots: j.hotspots || [] });
    } catch (e: any) { setError(e.message || 'Chargement impossible.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const post = async (key: string, body: any) => {
    setBusy(key); setNotice(''); setError('');
    try {
      const r = await fetch('/api/v1/management/monpays', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'Action impossible.');
      setNotice('Enregistré.'); await load(); return true;
    } catch (e: any) { setError(e.message || 'Action impossible.'); return false; }
    finally { setBusy(''); }
  };

  const Actions = ({ kind, id, status }: { kind: 'company' | 'driver' | 'hotspot'; id: number; status: string }) => {
    const k = `${kind}${id}`;
    const ok = status === 'verified' || status === 'approved';
    return (
      <div className="flex flex-col gap-2 min-w-[220px]">
        {!ok && <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" disabled={!!busy} onClick={() => post(k, { action: kind, decision: 'approve', id })}>{busy === k ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}Valider et rendre visible</Button>}
        <Input placeholder="Motif (refus ou suspension)" value={reasons[k] || ''} onChange={e => setReasons(r => ({ ...r, [k]: e.target.value }))} />
        <div className="flex gap-2">
          {!ok && status !== 'rejected' && <Button size="sm" variant="outline" className="flex-1 text-red-700" disabled={!!busy} onClick={() => post(k, { action: kind, decision: 'reject', id, reason: reasons[k] || '' })}><X className="h-4 w-4 mr-1" />Refuser</Button>}
          {ok && <Button size="sm" variant="outline" className="flex-1 text-red-700" disabled={!!busy} onClick={() => post(k, { action: kind, decision: 'suspend', id, reason: reasons[k] || '' })}><Ban className="h-4 w-4 mr-1" />Suspendre</Button>}
        </div>
      </div>
    );
  };

  const tabs: { key: Tab; label: string; icon: any; n: number }[] = [
    { key: 'companies', label: 'Entreprises', icon: Store, n: data.companies.filter(c => c.status === 'pending').length },
    { key: 'drivers', label: 'Chauffeurs taxi', icon: Car, n: data.drivers.filter(c => c.status === 'pending').length },
    { key: 'points', label: 'Points CashPay', icon: MapPin, n: 0 },
    { key: 'wifi', label: 'Réseaux Wi-Fi', icon: Wifi, n: data.hotspots.filter(c => c.status === 'pending').length },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">MonPays : validations</h1>
        <p className="text-muted-foreground text-sm">Tout le monde peut soumettre sa demande. Une entreprise, un chauffeur ou un point n'est visible par le public qu'après votre validation.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <Button key={t.key} variant={tab === t.key ? 'default' : 'outline'} onClick={() => setTab(t.key)}>
            <t.icon className="h-4 w-4 mr-2" />{t.label}{t.n > 0 && <Badge className="ml-2 bg-amber-500 text-white">{t.n}</Badge>}
          </Button>
        ))}
        <Button variant="ghost" onClick={load} disabled={loading}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Actualiser'}</Button>
      </div>
      {error && <div className="rounded-md bg-red-50 text-red-700 px-3 py-2 text-sm">{error}</div>}
      {notice && <div className="rounded-md bg-emerald-50 text-emerald-700 px-3 py-2 text-sm">{notice}</div>}

      {tab === 'companies' && (
        <div className="grid gap-3">
          {!loading && data.companies.length === 0 && <p className="text-sm text-muted-foreground">Aucune entreprise.</p>}
          {data.companies.map(c => (
            <Card key={c.id}><CardContent className="p-4 flex flex-wrap gap-4 justify-between">
              <div className="space-y-1 min-w-[240px]">
                <div className="flex items-center gap-2"><span className="font-semibold">{c.company_name}</span>{badge(c.status)}</div>
                <div className="text-sm text-muted-foreground">{[c.category, c.country].filter(Boolean).join(' · ')}</div>
                <div className="text-sm">{[c.address, c.commune, c.province].filter(Boolean).join(', ') || 'Adresse non renseignée'}</div>
                <div className="text-xs text-muted-foreground">Propriétaire : {c.owner_name || '—'} {c.phone ? `· ${c.phone}` : ''} {c.email ? `· ${c.email}` : ''}</div>
                {c.latitude == null && <div className="text-xs text-amber-700">Position sur la carte non renseignée.</div>}
                {c.review_note && <div className="text-xs text-red-700">Motif : {c.review_note}</div>}
              </div>
              <Actions kind="company" id={c.id} status={c.status} />
            </CardContent></Card>
          ))}
        </div>
      )}

      {tab === 'drivers' && (
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base flex items-center gap-2"><Plus className="h-4 w-4" />Ajouter un chauffeur</CardTitle><CardDescription>Le compte CashPay du chauffeur est retrouvé par son téléphone. Le chauffeur ajouté ici est validé tout de suite.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-3">
              {([['phone', 'Téléphone du compte'], ['fullName', 'Nom complet'], ['vehicleModel', 'Véhicule (marque, modèle)'], ['vehicleColor', 'Couleur'], ['plate', 'Plaque'], ['licenseNumber', 'N° du permis'], ['idNumber', "N° de la pièce d'identité"]] as const).map(([k, l]) => (
                <div key={k} className="space-y-1"><Label>{l}</Label><Input value={(driver as any)[k]} onChange={e => setDriver(d => ({ ...d, [k]: e.target.value }))} /></div>
              ))}
              <div className="flex items-end"><Button disabled={!!busy} onClick={async () => { if (await post('add', { action: 'addDriver', ...driver })) setDriver({ phone: '', fullName: '', vehicleModel: '', vehicleColor: '', plate: '', licenseNumber: '', idNumber: '' }); }}>{busy === 'add' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Ajouter et valider'}</Button></div>
            </CardContent>
          </Card>
          <div className="grid gap-3">
            {!loading && data.drivers.length === 0 && <p className="text-sm text-muted-foreground">Aucun chauffeur.</p>}
            {data.drivers.map(d => (
              <Card key={d.user_id}><CardContent className="p-4 flex flex-wrap gap-4 justify-between">
                <div className="space-y-1 min-w-[240px]">
                  <div className="flex items-center gap-2"><span className="font-semibold">{d.full_name}</span>{badge(d.status)}{d.is_online && <Badge className="bg-sky-100 text-sky-800">En ligne</Badge>}</div>
                  <div className="text-sm">{[d.vehicle_model, d.vehicle_color, d.plate].filter(Boolean).join(' · ')}</div>
                  <div className="text-xs text-muted-foreground">Permis : {d.license_number || '—'} · Pièce : {d.id_number || '—'} · Tél. {d.phone || '—'} · {d.rides_count} course(s)</div>
                  {d.reject_reason && <div className="text-xs text-red-700">Motif : {d.reject_reason}</div>}
                </div>
                <Actions kind="driver" id={d.user_id} status={d.status} />
              </CardContent></Card>
            ))}
          </div>
        </div>
      )}

      {tab === 'wifi' && (
        <div className="grid gap-3">
          {!loading && data.hotspots.length === 0 && <p className="text-sm text-muted-foreground">Aucun réseau Wi-Fi.</p>}
          {data.hotspots.map(h => (
            <Card key={h.id}><CardContent className="p-4 flex flex-wrap gap-4 justify-between">
              <div className="space-y-1 min-w-[240px]">
                <div className="flex items-center gap-2"><span className="font-semibold">{h.name}</span>{badge(h.status)}{h.router_last_seen && Date.now() - new Date(h.router_last_seen).getTime() < 180000 ? <Badge className="bg-sky-100 text-sky-800">Routeur connecté</Badge> : <Badge variant="outline">Routeur non connecté</Badge>}</div>
                <div className="text-sm">{[h.address, h.commune, h.province].filter(Boolean).join(', ') || 'Adresse non renseignée'}</div>
                <div className="text-xs text-muted-foreground">Wi-Fi : {h.ssid || '—'} · Propriétaire : {h.owner_name || '—'} {h.owner_phone ? `· ${h.owner_phone}` : ''}</div>
              </div>
              <Actions kind="hotspot" id={h.id} status={h.status === 'active' ? 'approved' : h.status} />
            </CardContent></Card>
          ))}
        </div>
      )}

      {tab === 'points' && (
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base flex items-center gap-2"><Plus className="h-4 w-4" />Enregistrer un point CashPay</CardTitle><CardDescription>Agence, shop ou agent de retrait, avec son adresse et sa position GPS (latitude et longitude relevées sur la carte).</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-3">
              <div className="space-y-1"><Label>Type</Label>
                <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={point.kind} onChange={e => setPoint(p => ({ ...p, kind: e.target.value }))}>
                  <option value="agency">Agence</option><option value="shop">Shop</option><option value="agent">Agent de retrait</option>
                </select></div>
              {([['name', 'Nom'], ['province', 'Province'], ['commune', 'Commune ou cité'], ['address', 'Adresse'], ['phone', 'Téléphone'], ['openingHours', 'Horaires'], ['latitude', 'Latitude'], ['longitude', 'Longitude'], ['country', 'Pays (administration seulement)']] as const).map(([k, l]) => (
                <div key={k} className="space-y-1"><Label>{l}</Label><Input value={(point as any)[k]} onChange={e => setPoint(p => ({ ...p, [k]: e.target.value }))} /></div>
              ))}
              <div className="flex items-end"><Button disabled={!!busy} onClick={async () => { if (await post('pt', { action: 'point', ...point })) setPoint(p => ({ ...p, name: '', address: '', phone: '', latitude: '', longitude: '' })); }}>{busy === 'pt' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Enregistrer'}</Button></div>
            </CardContent>
          </Card>
          <div className="grid gap-3">
            {!loading && data.points.length === 0 && <p className="text-sm text-muted-foreground">Aucun point enregistré.</p>}
            {data.points.map(p => (
              <Card key={p.id}><CardContent className="p-4 space-y-1">
                <div className="flex items-center gap-2"><span className="font-semibold">{p.name}</span>{badge(p.status)}<Badge variant="outline">{p.kind === 'agency' ? 'Agence' : p.kind === 'shop' ? 'Shop' : 'Agent de retrait'}</Badge></div>
                <div className="text-sm">{[p.address, p.commune, p.province].filter(Boolean).join(', ')}</div>
                <div className="text-xs text-muted-foreground">{p.latitude}, {p.longitude} · {p.phone || '—'} · {p.opening_hours || ''}</div>
              </CardContent></Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
