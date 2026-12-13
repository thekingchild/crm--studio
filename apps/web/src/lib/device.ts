export const sessionChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new BroadcastChannel('crm-session') : null;

export async function disconnectPush() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return;
  const notifications = await registration.getNotifications?.({ tag: 'crm-task' });
  notifications?.forEach(item => item.close());
  const subscription = await registration.pushManager?.getSubscription();
  await subscription?.unsubscribe();
}
