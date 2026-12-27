import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { db } from '@/lib/db';
import { CHAT_MIME_EXTENSIONS, attachmentDiskPath } from '@/lib/chat-attachments';

/**
 * Sert les fichiers écrits dans /public APRÈS le démarrage du serveur (images, audios, documents du chat,
 * MonPays…). Next.js en production ne connaît que les fichiers présents au build : sans cette route,
 * un fichier téléversé n'est visible qu'après un nouveau build.
 * Atteinte via des réécritures « fallback » (next.config.js) : /images/x → /api/uploads/images/x,
 * donc le premier segment est la racine (images | uploads).
 */
export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    webm: 'audio/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
    mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', pdf: 'application/pdf', doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const ALLOWED_ROOTS = ['images', 'uploads', 'onchat'];
Object.entries(CHAT_MIME_EXTENSIONS).forEach(([mime, extension]) => {
    if (!TYPES[extension.slice(1)]) TYPES[extension.slice(1)] = mime;
});

export async function GET(request: NextRequest, { params }: { params: { path: string[] } }) {
    const [root, ...rest] = params.path || [];
    if (!root || !ALLOWED_ROOTS.includes(root) || rest.length === 0) {
        return new NextResponse('Introuvable', { status: 404 });
    }

    let privateAttachment = false;
    if (root === 'onchat') {
        if (rest.length !== 2 || !/^\d+$/.test(rest[0]) || !/^[a-f0-9-]{36}\.[a-z0-9]+$/.test(rest[1])) return new NextResponse('Introuvable', { status: 404 });
        const user = await getAuthenticatedUser();
        if (!user) return new NextResponse('Authentification requise', { status: 401 });
        if (Number(rest[0]) !== Number(user.id)) {
            const fileUrl = `/api/uploads/onchat/${rest.join('/')}`;
            const { rows } = await db.query(`SELECT 1 FROM messages m
                JOIN conversation_participants cp ON cp.conversation_id = m.conversation_id
                WHERE cp.user_id = $1 AND m.metadata::jsonb->>'fileUrl' = $2 LIMIT 1`, [user.id, fileUrl]);
            if (!rows.length) {
                const group = await db.query(`SELECT 1 FROM group_messages gm JOIN group_members member ON member.group_id = gm.group_id
                    WHERE member.user_id = $1 AND member.status = 'active' AND gm.metadata::jsonb->>'fileUrl' = $2 LIMIT 1`, [user.id, fileUrl]);
                if (!group.rows.length) return new NextResponse('Introuvable', { status: 404 });
            }
        }
        privateAttachment = true;
    }
    const base = root === 'onchat' ? path.join(process.cwd(), 'storage', 'onchat') : path.join(process.cwd(), 'public', root);
    const target = privateAttachment ? attachmentDiskPath(rest[0], rest[1]) : path.normalize(path.join(base, ...rest));
    if (!target.startsWith(base + path.sep)) return new NextResponse('Introuvable', { status: 404 }); // anti path-traversal

    const ext = path.extname(target).slice(1).toLowerCase();
    const type = TYPES[ext];
    if (!type) return new NextResponse('Type non autorisé', { status: 415 });

    let size: number;
    try {
        size = (await fs.stat(target)).size;
    } catch {
        return new NextResponse('Introuvable', { status: 404 });
    }
    const cache = privateAttachment ? 'private, no-store' : 'public, max-age=3600';
    const isVideo = type.startsWith('video/');
    const contentType = ext === 'webm' && target.includes(`${path.sep}videos${path.sep}`) ? 'video/webm' : type;

    // Lecture partielle : on ne lit que les octets demandés (lecture vidéo rapide, démarrage immédiat, pas de fichier entier en mémoire).
    const readSlice = async (start: number, end: number) => {
        const handle = await fs.open(target, 'r');
        try {
            const length = end - start + 1;
            const buf = Buffer.alloc(length);
            await handle.read(buf, 0, length, start);
            return new Uint8Array(buf);
        } finally { await handle.close(); }
    };

    const range = request.headers.get('range');
    if (range || isVideo) {
        const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
        let start = 0;
        // Sans borne de fin, on sert un premier morceau de 1 Mo maximum pour démarrer vite.
        const CHUNK = 1024 * 1024;
        let end = Math.min(size - 1, start + CHUNK - 1);
        let valid = !range || Boolean(match && (match[1] || match[2]));
        if (range && valid && match) {
            if (!match[1]) {
                const suffix = Number(match[2]);
                valid = Number.isSafeInteger(suffix) && suffix > 0;
                start = Math.max(0, size - suffix);
                end = size - 1;
            } else {
                start = Number(match[1]);
                end = match[2] ? Math.min(Number(match[2]), size - 1) : Math.min(size - 1, start + CHUNK - 1);
                valid = Number.isSafeInteger(start) && Number.isSafeInteger(end);
            }
        }
        if (!valid || start > end || start >= size) {
            return new NextResponse(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Cache-Control': cache } });
        }
        return new NextResponse(await readSlice(start, end), {
            status: 206,
            headers: {
                'Content-Type': contentType,
                'Content-Range': `bytes ${start}-${end}/${size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': String(end - start + 1),
                'Cache-Control': cache,
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }

    const data = await fs.readFile(target);
    return new NextResponse(new Uint8Array(data), {
        headers: {
            'Content-Type': contentType,
            'Content-Length': String(size),
            'Accept-Ranges': 'bytes',
            'Cache-Control': cache,
            'X-Content-Type-Options': 'nosniff',
        },
    });
}
