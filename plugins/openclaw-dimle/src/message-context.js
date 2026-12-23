// Room data only. Never fetch a user supplied URL or forward credentials.
export function attachmentMetadata(event) {
  if (!['file','image'].includes(event.type)) return [];
  if (Array.isArray(event.attachments)) return event.attachments.slice(0,5).flatMap(file =>
    file && typeof file === 'object' ? attachmentMetadata({...file, type:'file', attachments:undefined}) : []);
  const attachment = {type:event.type, name:String(event.name || 'attachment').slice(0,256)};
  if (typeof event.mime === 'string') attachment.mime=event.mime.slice(0,128);
  if (Number.isSafeInteger(event.size) && event.size >= 0) attachment.size=event.size;
  // Dimle-issued upload paths only; no remote destinations, query tokens or traversal.
  if (typeof event.url === 'string' && /^\/uploads\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(event.url)
      && !event.url.split('/').some(p=>p==='.'||p==='..')) attachment.path=event.url;
  return [attachment];
}
export function contextMessage(event) {
  const attachments=attachmentMetadata(event);
  const message=typeof event.message==='string' && event.message
    ? event.message : attachments.length ? '[attachment: '+attachments[0].name+']' : '['+(event.type||'event')+']';
  return {id:event.id,username:String(event.username||'').slice(0,256),message:message.slice(0,2000),...(attachments.length?{attachments}:{})};
}
