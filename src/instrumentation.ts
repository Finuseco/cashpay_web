/** Démarre le travailleur « miroir carte » dès que le serveur Next.js démarre (processus Node uniquement). */
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { startCardMirrorWorker, ensureCardMirrorSchema } = await import('@/lib/card-mirror');
        await ensureCardMirrorSchema().catch(() => {});
        startCardMirrorWorker();
    }
}
