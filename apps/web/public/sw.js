/* VEYA service worker: only handles push. No caching, no offline behaviour.
 * Pushes carry no payload (nothing about who or what is sent through the push service),
 * so the text is deliberately generic. Opening the app shows the real notification. */
self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("VEYA", {
      body: "You have something new.",
      tag: "veya-new",
      icon: "/icon.svg",
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          c.navigate("/notifications");
          return c.focus();
        }
      }
      return self.clients.openWindow("/notifications");
    }),
  );
});
