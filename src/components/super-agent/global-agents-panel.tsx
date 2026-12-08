'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Globe2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAlertDialog } from '@/hooks/use-alert-dialog';
import { getWalletInfo } from '@/lib/actions/wallet.actions';
import { appointGlobalAgent, getCountryGlobalAgents, revokeGlobalAgent } from '@/lib/actions/super-agent/staff.actions';

/** Nomination / retrait des Agents globaux (rôle permanent, sans abonnement). */
export function GlobalAgentsPanel({ adminId, country }: { adminId: number; country: string }) {
  const { openAlert } = useAlertDialog();
  const [agents, setAgents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [wallet, setWallet] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<any>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setAgents(await getCountryGlobalAgents(country)); } catch { setAgents([]); }
    setLoading(false);
  }, [country]);
  useEffect(() => { load(); }, [load]);

  const appoint = async () => {
    setBusy(true);
    try {
      const info = await getWalletInfo(wallet.trim().toUpperCase());
      if (!info.success || !info.userId) throw new Error(info.error || 'Portefeuille introuvable.');
      const r = await appointGlobalAgent(adminId, info.userId, pin);
      if (!r.success) throw new Error(r.error);
      openAlert({ title: 'Agent global nommé', description: `${info.userName} est désormais Agent global (sans abonnement).`, variant: 'success' });
      setOpen(false); setWallet(''); setPin(''); load();
    } catch (e: any) {
      openAlert({ title: 'Erreur', description: e.message, variant: 'error' });
    }
    setBusy(false);
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    setBusy(true);
    const r = await revokeGlobalAgent(adminId, revokeTarget.id, pin);
    setBusy(false);
    if (r.success) { setRevokeTarget(null); setPin(''); load(); }
    else openAlert({ title: 'Erreur', description: r.error, variant: 'error' });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-zinc-400">Agents nommés par l'administration : mêmes services qu'un agent, sans renouvellement d'abonnement.</p>
        <Button variant="gradient" onClick={() => setOpen(true)}><UserPlus className="h-4 w-4 mr-2" />Nommer un Agent global</Button>
      </div>
      <Card className="bg-zinc-800 border-zinc-700 text-white">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="border-zinc-700">
                <TableHead className="text-zinc-400">Agent global</TableHead>
                <TableHead className="text-zinc-400">Pays</TableHead>
                <TableHead className="text-right text-zinc-400">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={3} className="text-center py-10"><Loader2 className="animate-spin mx-auto text-primary" /></TableCell></TableRow>
              ) : agents.length === 0 ? (
                <TableRow><TableCell colSpan={3} className="text-center py-8 text-zinc-500"><Globe2 className="h-5 w-5 mx-auto mb-2" />Aucun agent global.</TableCell></TableRow>
              ) : agents.map(a => (
                <TableRow key={a.id} className="border-zinc-700">
                  <TableCell><p className="text-sm font-bold">{a.full_name}</p><p className="text-[10px] text-zinc-500 font-mono">{a.id_wallet}</p></TableCell>
                  <TableCell>{a.country}</TableCell>
                  <TableCell className="text-right"><Button variant="ghost" size="sm" className="text-red-400" onClick={() => { setPin(''); setRevokeTarget(a); }}>Retirer</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={o => { if (!busy) setOpen(o); }}>
        <DialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto bg-zinc-900 border-zinc-800 text-white">
          <DialogHeader><DialogTitle>Nommer un Agent global</DialogTitle><DialogDescription>Saisissez l'ID portefeuille du compte (Client ou Agent) et votre PIN.</DialogDescription></DialogHeader>
          <Input placeholder="ID portefeuille (ex. CD0100000001)" value={wallet} onChange={e => setWallet(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} className="font-mono tracking-widest" />
          <Input type="password" inputMode="numeric" maxLength={4} placeholder="Votre PIN" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Annuler</Button>
            <Button variant="gradient" onClick={appoint} disabled={busy || wallet.length < 12 || pin.length < 4}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Nommer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!revokeTarget} onOpenChange={o => { if (!busy && !o) setRevokeTarget(null); }}>
        <DialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto bg-zinc-900 border-zinc-800 text-white">
          <DialogHeader><DialogTitle>Retirer le rang Agent global</DialogTitle><DialogDescription>{revokeTarget?.full_name} redeviendra Agent avec abonnement expiré, à renouveler.</DialogDescription></DialogHeader>
          <Input type="password" inputMode="numeric" maxLength={4} placeholder="Votre PIN" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRevokeTarget(null)} disabled={busy}>Annuler</Button>
            <Button variant="destructive" onClick={revoke} disabled={busy || pin.length < 4}>Retirer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
