// Only intercept the PWA share POST; no health data or image uploads to the host.
const scope = self.registration.scope;
const cacheName = 'glucose-share-inbox:' + scope;
const ttl = 15 * 60 * 1000;
const inboxURL = (token) => new URL('./__share_inbox__?token=' + token, scope).href;
async function purge(cache) {
  for (const request of await cache.keys()) {
    const token = new URL(request.url).searchParams.get('token') || '';
    const time = Number(token.split('-')[0]);
    if (!time || Date.now()-time > ttl) await cache.delete(request);
  }
}
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async()=>{
  await purge(await caches.open(cacheName)); await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const target = new URL('./index.html', scope);
  if (event.request.method !== 'POST' || url.origin !== target.origin || url.pathname !== target.pathname || url.searchParams.get('share') !== 'receive') return;
  event.respondWith((async()=>{
    const result = new URL('./index.html', scope);
    try {
      const data = await event.request.formData();
      const files = data.getAll('photos').filter(f=>f instanceof File && f.size>0 && (/^image\//i.test(f.type)||(!f.type&&/\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(f.name))));
      if (!files.length) throw Error('no-images');
      if (files.length>20 || files.reduce((n,f)=>n+f.size,0)>100*1024*1024) throw Error('limit');
      const cache = await caches.open(cacheName);
      await purge(cache);
      const token = Date.now()+'-'+crypto.randomUUID();
      const body = new FormData();
      for (const file of files) body.append('photos',file,file.name);
      await cache.put(inboxURL(token),new Response(body,{headers:{'Cache-Control':'no-store'}}));
      result.searchParams.set('shareToken',token);
    } catch(e) {
      result.searchParams.set('shareError',e.message==='limit'?'limit':e.message==='no-images'?'empty':'receive');
    }
    return Response.redirect(result.href,303);
  })());
});
