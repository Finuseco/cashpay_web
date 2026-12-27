import { notifyFollowersOfPublication } from '@/lib/follower-notify';
import {generateVideoThumbnail} from '@/lib/video-thumbnail';
import { insertPublishedVideo } from '@/lib/video-sounds';
import { verifiedVideoDuration, VideoPolicyError } from '@/lib/video-policy';
import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { db } from "@/lib/db";
import { ensureVideoSocialTables } from "@/lib/onchat-video-schema";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";

const BASE_URL = "https://app.cashpay-all.com";
const MAX_VIDEO_SIZE = 200 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska"
]);

function getExtension(fileName: string, mimeType: string) {
  const map: Record<string, string> = {
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "video/x-matroska": ".mkv"
  };

  return map[mimeType] || ".mp4";
}

async function resolvePublisher(
  publisherType: string,
  publisherId: number,
  userId: number
) {
  if (publisherType === "user") {
    if (publisherId !== userId) {
      return null;
    }

    const result = await db.query(
      `
      SELECT
        id,
        full_name,
        first_name,
        last_name,
        profile_photo
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [publisherId]
    );

    if (!result.rows[0]) {
      return null;
    }

    const user = result.rows[0];

    return {
      ownerType: "user",
      ownerId: user.id,
      type: "user",
      id: user.id,
      name:
        user.full_name ||
        [user.first_name, user.last_name].filter(Boolean).join(" ") ||
        "Utilisateur",
      avatarUrl: user.profile_photo || null
    };
  }

  const entity = await db.query(
    `
    SELECT
      id,
      owner_user_id,
      entity_type,
      entity_name,
      profile_photo,
      visibility
    FROM followable_entities
    WHERE id = $1
      AND entity_type = $2
    LIMIT 1
    `,
    [publisherId, publisherType]
  );

  if (!entity.rows[0]) {
    return null;
  }

  const row = entity.rows[0];

  if (Number(row.owner_user_id) !== Number(userId)) {
    return null;
  }

  return {
    ownerType: publisherType,
    ownerId: row.id,
    type: publisherType,
    id: row.id,
    name: row.entity_name,
    avatarUrl: row.profile_photo || null
  };
}

export async function POST(request: NextRequest) {
  await ensureVideoSocialTables();
  let unpublishedFile: string | null = null;
  try {
    const user = await getAuthenticatedUser();

    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: "Authentification requise" },
        { status: 401 }
      );
    }

    const formData = await request.formData();

    const file = formData.get("video") ?? formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { success: false, error: "Le fichier vidéo est requis dans le champ video ou file" },
        { status: 400 }
      );
    }

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      return NextResponse.json(
        {
          success: false,
          error: "Format vidéo non supporté"
        },
        { status: 400 }
      );
    }

    if (file.size <= 0) {
      return NextResponse.json(
        { success: false, error: "La vidéo est vide" },
        { status: 400 }
      );
    }

    if (file.size > MAX_VIDEO_SIZE) {
      return NextResponse.json(
        {
          success: false,
          error: "La vidéo dépasse la taille maximale autorisée de 200 MB"
        },
        { status: 413 }
      );
    }

    const publisherType =
      String(formData.get("publisherType") || "user").trim();

    const publisherIdRaw = formData.get("publisherId");

    const publisherId = publisherIdRaw && Number(publisherIdRaw) > 0
      ? Number(publisherIdRaw)
      : Number(user.id);

    if (!Number.isInteger(publisherId) || publisherId <= 0) {
      return NextResponse.json(
        { success: false, error: "publisherId invalide" },
        { status: 400 }
      );
    }

    const publisher = await resolvePublisher(
      publisherType,
      publisherId,
      Number(user.id)
    );

    if (!publisher) {
      return NextResponse.json(
        {
          success: false,
          error: "Le diffuseur demandé n'existe pas ou n'appartient pas à l'utilisateur"
        },
        { status: 403 }
      );
    }

    const durationRaw = formData.get("durationSeconds");
    let durationSeconds = durationRaw
      ? Number(durationRaw)
      : null;

    if (
      durationSeconds !== null &&
      (!Number.isFinite(durationSeconds) || durationSeconds < 0)
    ) {
      return NextResponse.json(
        { success: false, error: "durationSeconds invalide" },
        { status: 400 }
      );
    }

    const thumbnailUrlRaw = formData.get("thumbnailUrl");
    let thumbnailUrl =
      typeof thumbnailUrlRaw === "string" && thumbnailUrlRaw.trim()
        ? thumbnailUrlRaw.trim()
        : null;

    const buffer = Buffer.from(await file.arrayBuffer());
    durationSeconds = Math.ceil(await verifiedVideoDuration(buffer));

    const extension = getExtension(file.name, file.type);
    const fileName = `${crypto.randomUUID()}${extension}`;

    const relativeDirectory = "images/videos";
    const absoluteDirectory = path.join(
      process.cwd(),
      "public",
      relativeDirectory
    );

    await fs.mkdir(absoluteDirectory, {
      recursive: true
    });

    const absoluteFilePath = path.join(
      absoluteDirectory,
      fileName
    );

    unpublishedFile = absoluteFilePath;
    await fs.writeFile(absoluteFilePath, buffer);

    const fileUrl = `${BASE_URL}/${relativeDirectory}/${fileName}`;
    if(!thumbnailUrl){const posterName=`${fileName}.jpg`;if(await generateVideoThumbnail(absoluteFilePath,path.join(absoluteDirectory,posterName)))thumbnailUrl=`${BASE_URL}/${relativeDirectory}/${posterName}`;}

    const result = await insertPublishedVideo(
      `
      INSERT INTO media (
        owner_type,
        owner_id,
        media_type,
        file_name,
        file_path,
        mime_type,
        file_size,
        visibility,
        expires_at,
        file_url,
        duration_seconds,
        thumbnail_url
      )
      VALUES (
        $1,
        $2,
        'video',
        $3,
        $4,
        $5,
        $6,
        'public',
        NOW() + INTERVAL '1 month',
        $7,
        $8,
        $9
      )
      RETURNING
        id,
        owner_type,
        owner_id,
        media_type,
        file_name,
        file_path,
        mime_type,
        file_size,
        visibility,
        created_at,
        updated_at,
        expires_at,
        file_url,
        duration_seconds,
        thumbnail_url
      `,
      [
        publisher.ownerType,
        publisher.ownerId,
        file.name,
        `/${relativeDirectory}/${fileName}`,
        file.type,
        file.size,
        fileUrl,
        durationSeconds,
        thumbnailUrl
      ], formData, Number(user.id)
    );

    const media = result.rows[0];
    unpublishedFile = null;
    void notifyFollowersOfPublication(Number(user.id), 'video');

    return NextResponse.json(
      {
        success: true,
        video: {
          id: media.id,
          type: "video",
          url: media.file_url || fileUrl,
          thumbnailUrl: media.thumbnail_url,
          durationSeconds: media.duration_seconds,
          visibility: media.visibility,
          createdAt: media.created_at,
          expiresAt: media.expires_at,
          publisher
        },
        interactions: {
          likes: 0,
          comments: 0,
          isLiked: false
        },
        follow: {
          isFollowing: false
        }
      },
      { status: 201 }
    );
  } catch (error) {
    if (unpublishedFile) await fs.unlink(unpublishedFile).catch(() => undefined);
    if (error instanceof VideoPolicyError) return NextResponse.json({ success: false, error: error.message }, { status: 422 });
    console.error("VIDEO_PUBLISH_ERROR", error);

    return NextResponse.json(
      {
        success: false,
        error: "Impossible de publier la vidéo"
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  await ensureVideoSocialTables();
  try {
    const user = await getAuthenticatedUser();
    const userId = user?.id ? Number(user.id) : null;

    const { searchParams } = new URL(request.url);

    const publisherValue=searchParams.get('publisherId');
    const publisherId=publisherValue===null?null:Number(publisherValue);
    if(publisherId!==null&&(!Number.isSafeInteger(publisherId)||publisherId<=0))return NextResponse.json({success:false,error:'Créateur invalide.'},{status:400});
    const feed=searchParams.get('feed') || 'mine';
    if(!['mine','following','explore','favorites','popular','friends'].includes(feed))return NextResponse.json({success:false,error:'Fil invalide.'},{status:400});
    if(!userId&&!publisherId&&feed!=='explore'&&feed!=='popular')return NextResponse.json({success:false,error:'Connectez-vous pour consulter vos abonnements.'},{status:401});

    const limitRaw = Number(searchParams.get("limit") || 20);
    const offsetRaw = Number(searchParams.get("offset") || 0);

    const limit = Math.min(
      Math.max(Number.isFinite(limitRaw) ? limitRaw : 20, 1),
      50
    );

    const offset = Math.max(
      Number.isFinite(offsetRaw) ? offsetRaw : 0,
      0
    );

    const result = await db.query(
      `
      SELECT
        m.id,
        EXISTS(SELECT 1 FROM onchat_video_favorites vf WHERE vf.media_id=m.id AND vf.user_id=$3) AS is_favorite,
        (SELECT COUNT(*)::int FROM onchat_video_favorites vf WHERE vf.media_id=m.id) AS favorites_count,
        sound.title AS sound_title,sound.author_user_id AS sound_author_id,sound_user.full_name AS sound_author_name,sound_user.profile_photo AS sound_author_avatar,
        COALESCE(sound.source_media_id,sound.media_id) AS sound_source_id,
        (sound_root.allow_reuse=TRUE AND sound_media.visibility='public' AND (sound_media.expires_at IS NULL OR sound_media.expires_at>NOW())) AS sound_allow_reuse,
        CASE WHEN sound_media.visibility='public' AND (sound_media.expires_at IS NULL OR sound_media.expires_at>NOW()) THEN COALESCE(sound_media.file_url,'https://app.cashpay-all.com'||sound_media.file_path) ELSE '' END AS sound_url,
        m.owner_type,
        m.owner_id,
        m.media_type,
        m.file_name,
        m.file_path,
        m.mime_type,
        m.file_size,
        m.visibility,
        m.created_at,
        m.updated_at,
        m.expires_at,
        m.file_url,
        m.duration_seconds,
        m.thumbnail_url,
        COALESCE(publisher_user.full_name, publisher_entity.entity_name) AS publisher_name,
        COALESCE(publisher_user.profile_photo, publisher_entity.profile_photo) AS publisher_avatar,
        publisher_user.id_wallet AS publisher_wallet,
        CASE WHEN $3::integer IS NULL OR m.owner_type <> 'user' THEN FALSE ELSE EXISTS(SELECT 1 FROM user_followers uf WHERE uf.follower_user_id = $3 AND uf.followed_user_id = m.owner_id) END AS is_following,

        COALESCE(
          (
            SELECT COUNT(*)
            FROM media_likes ml
            WHERE ml.media_id = m.id
          ),
          0
        ) AS likes_count,

        COALESCE(
          (
            SELECT COUNT(*)
            FROM media_comments mc
            WHERE mc.media_id = m.id
          ),
          0
        ) AS comments_count,

        CASE
          WHEN $3::integer IS NULL THEN false
          ELSE EXISTS (
            SELECT 1
            FROM media_likes ml2
            WHERE ml2.media_id = m.id
              AND ml2.user_id = $3
          )
        END AS is_liked

      FROM media m
      LEFT JOIN onchat_video_sounds sound ON sound.media_id=m.id
      LEFT JOIN onchat_video_sounds sound_root ON sound_root.media_id=COALESCE(sound.source_media_id,sound.media_id)
      LEFT JOIN media sound_media ON sound_media.id=sound_root.media_id
      LEFT JOIN users sound_user ON sound_user.id=sound.author_user_id
      LEFT JOIN users publisher_user ON m.owner_type = 'user' AND publisher_user.id = m.owner_id
      LEFT JOIN followable_entities publisher_entity ON m.owner_type <> 'user' AND publisher_entity.id = m.owner_id AND publisher_entity.entity_type = m.owner_type
      WHERE m.media_type = 'video'
        AND (m.visibility = 'public' OR ($5 = 'mine' AND m.owner_type = 'user' AND m.owner_id = $3::integer))
        AND (m.expires_at IS NULL OR m.expires_at > NOW())
        AND ($4::integer IS NULL OR (m.owner_type='user' AND m.owner_id=$4))
        AND ($4::integer IS NOT NULL OR $5 IN ('explore','popular') OR (m.owner_type='user' AND $5='mine' AND m.owner_id=$3) OR ($5='following' AND m.owner_type='user' AND EXISTS(SELECT 1 FROM user_followers f WHERE f.follower_user_id=$3 AND f.followed_user_id=m.owner_id)) OR ($5='friends' AND m.owner_type='user' AND EXISTS(SELECT 1 FROM user_followers f1 WHERE f1.follower_user_id=$3 AND f1.followed_user_id=m.owner_id) AND EXISTS(SELECT 1 FROM user_followers f2 WHERE f2.follower_user_id=m.owner_id AND f2.followed_user_id=$3)) OR ($5='favorites' AND EXISTS(SELECT 1 FROM onchat_video_favorites f WHERE f.user_id=$3 AND f.media_id=m.id)))

      ORDER BY (CASE WHEN $5 = 'popular' THEN (SELECT COUNT(*) FROM media_likes ml3 WHERE ml3.media_id = m.id) ELSE 0 END) DESC, m.created_at DESC, m.id DESC
      LIMIT $1
      OFFSET $2
      `,
      [limit, offset, userId, publisherId, feed]
    );

    const videos = result.rows.map((row: any) => ({
      id: row.id,
      sound: row.sound_source_id?{sourceId:row.sound_source_id,title:row.sound_title,authorId:row.sound_author_id,authorName:row.sound_author_name,authorAvatar:row.sound_author_avatar?.startsWith('/')?`${BASE_URL}${row.sound_author_avatar}`:row.sound_author_avatar,allowReuse:Boolean(row.sound_allow_reuse),url:row.sound_url||''}:null,
      shareUrl: `${BASE_URL}/onchat/videos/${row.id}`,
      type: "video",
      url:
        row.file_url ||
        (row.file_path
          ? `${BASE_URL}${row.file_path}`
          : null),
      thumbnailUrl: row.thumbnail_url || `${BASE_URL}/api/v1/media/videos/${row.id}/thumbnail`,
      durationSeconds: row.duration_seconds,
      visibility: row.visibility,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
      publisher: {
        type: row.owner_type,
        id: row.owner_id,
        name: row.publisher_name,
        walletId: row.publisher_wallet || null,
        avatarUrl: typeof row.publisher_avatar === "string" && row.publisher_avatar.startsWith("/") ? `${BASE_URL}${row.publisher_avatar}` : row.publisher_avatar
      },
      follow: { isFollowing: Boolean(row.is_following) },
      interactions: {
        isFavorite:Boolean(row.is_favorite), favorites:Number(row.favorites_count),
        likes: Number(row.likes_count),
        comments: Number(row.comments_count),
        isLiked: Boolean(row.is_liked)
      }
    }));

    return NextResponse.json({
      success: true,
      videos,
      pagination: {
        limit,
        offset,
        count: videos.length
      }
    });
  } catch (error) {
    console.error("VIDEO_LIST_ERROR", error);

    return NextResponse.json(
      {
        success: false,
        error: "Impossible de récupérer les vidéos"
      },
      { status: 500 }
    );
  }
}
