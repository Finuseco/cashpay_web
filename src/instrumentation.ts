/** Démarre, dès que le serveur Next.js démarre (processus Node uniquement) : les réglages de l'espace admin, puis le travailleur « miroir carte ». */
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { startPlatformSettingsRefresh, applyPlatformSettings } = await import('@/lib/platform-settings');
        await applyPlatformSettings().catch(() => {});
        startPlatformSettingsRefresh();
        const { startCardMirrorWorker, ensureCardMirrorSchema } = await import('@/lib/card-mirror');
        await ensureCardMirrorSchema().catch(() => {});
        startCardMirrorWorker();
    }
}
