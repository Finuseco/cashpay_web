import {db} from '@/lib/db';
export async function markChatRead(conversationId:string,userId:number) {
 if(!conversationId || !Number.isSafeInteger(userId)||userId<=0)throw new Error('Conversation invalide.');
 try{
  await db.query('SELECT onchat_mark_read($1,$2)',[conversationId,userId]);
 }catch(error:any){
  // La fonction SQL n'existe pas encore sur ce serveur (migration non appliquée) : on marque lu directement.
  if(error?.code!=='42883')throw error;
  if(conversationId.startsWith('g_'))return;
  const ok=await db.query('SELECT 1 FROM conversation_participants WHERE conversation_id::text=$1 AND user_id=$2',[conversationId,userId]);
  if(!ok.rows.length)throw Object.assign(new Error('Conversation inaccessible'),{code:'42501'});
  try{await db.query("UPDATE messages SET is_read=TRUE,status='read' WHERE conversation_id::text=$1 AND sender_id<>$2 AND is_read=FALSE",[conversationId,userId]);}
  catch{await db.query('UPDATE messages SET is_read=TRUE WHERE conversation_id::text=$1 AND sender_id<>$2 AND is_read=FALSE',[conversationId,userId]);}
 }
}
