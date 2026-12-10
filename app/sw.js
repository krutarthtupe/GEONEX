// Retirement-only worker for older GeoNex browser-notification registrations.
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil((async()=>{
  const sub=await self.registration.pushManager.getSubscription().catch(()=>null);
  if(sub)await sub.unsubscribe().catch(()=>{});
  await self.registration.unregister();
})()));
