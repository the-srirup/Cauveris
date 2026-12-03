"use client";

import { useEffect, useState } from "react";

export type NotificationType = "success" | "error" | "info" | "warning";

export interface NotificationAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface NotifyOptions {
  duration?: number;
  action?: NotificationAction;
}

interface NotificationItem {
  id: number;
  message: string;
  type: NotificationType;
  duration: number;
  action?: NotificationAction;
}

let notificationId = 0;

// Global state for notifications
const notifications: NotificationItem[] = [];
let listeners: ((items: NotificationItem[]) => void)[] = [];

function emit() {
  const snapshot = [...notifications];
  listeners.forEach((listener) => listener(snapshot));
}

export function dismissNotification(id: number) {
  const index = notifications.findIndex((n) => n.id === id);
  if (index !== -1) {
    notifications.splice(index, 1);
    emit();
  }
}

/**
 * Push a toast notification.
 *
 * Backward-compatible with both:
 *   notify("Saved", "success", 4000)
 * and the actionable v4 form:
 *   notify("Moved to Trash", "info", { duration: 7000, action: { label: "Undo", onClick: ... } })
 */
export const notify = (
  message: string,
  type: NotificationType = "info",
  durationOrOptions: number | NotifyOptions = 5000
): number => {
  const opts: NotifyOptions =
    typeof durationOrOptions === "number"
      ? { duration: durationOrOptions }
      : durationOrOptions || {};
  const duration = opts.duration ?? (opts.action ? 7000 : 5000);

  const item: NotificationItem = {
    id: ++notificationId,
    message,
    type,
    duration,
    action: opts.action,
  };

  notifications.push(item);
  emit();

  if (duration > 0) {
    setTimeout(() => dismissNotification(item.id), duration);
  }
  return item.id;
};

export function NotificationContainer() {
  const [notificationsState, setNotificationsState] = useState<NotificationItem[]>([]);

  useEffect(() => {
    const listener = (newNotifications: NotificationItem[]) => {
      setNotificationsState([...newNotifications]);
    };

    listeners.push(listener);
    listener([...notifications]);

    return () => {
      listeners = listeners.filter((l) => l !== listener);
    };
  }, []);

  if (notificationsState.length === 0) return null;

  return (
    <div
      className="fixed top-4 right-4 z-[var(--z-notification,80)] flex flex-col gap-2 max-w-sm w-full pointer-events-none"
      role="region"
      aria-label="Notifications"
    >
      {notificationsState.map((notification) => (
        <div
          key={notification.id}
          role={notification.type === "error" ? "alert" : "status"}
          className="pointer-events-auto flex items-center gap-3 px-3.5 py-3 rounded-[var(--radius-lg,8px)] border shadow-[var(--shadow-lg)] backdrop-blur-sm"
          style={{
            backgroundColor: "var(--surface-rail, var(--color-surface))",
            borderColor: "var(--color-border-default, var(--color-border))",
          }}
        >
          <div className="flex-shrink-0">
            {notification.type === "success" ? (
              <svg
                className="w-4 h-4 text-[var(--color-success-fg,var(--color-brand-success))]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            ) : notification.type === "error" ? (
              <svg
                className="w-4 h-4 text-[var(--color-danger-fg,var(--color-brand-danger))]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : notification.type === "warning" ? (
              <svg
                className="w-4 h-4 text-[var(--color-attention-fg,var(--color-brand-warning))]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
            ) : (
              <div className="w-2.5 h-2.5 bg-[var(--color-accent-fg,var(--color-accent))] rounded-full" />
            )}
          </div>

          <div className="flex-1 min-w-0">
            <p className="text-xs leading-snug text-[var(--color-fg-default,var(--color-text-primary))] break-words">
              {notification.message}
            </p>
          </div>

          {notification.action && (
            <button
              type="button"
              onClick={() => {
                const act = notification.action;
                dismissNotification(notification.id);
                void act?.onClick();
              }}
              className="flex-shrink-0 px-2.5 py-1 rounded-[var(--radius-sm,4px)] text-xs font-semibold bg-[var(--color-accent-muted)] text-[var(--color-accent-fg)] hover:bg-[var(--color-accent)] hover:text-[var(--color-fg-on-emphasis)] transition-colors"
            >
              {notification.action.label}
            </button>
          )}

          <button
            type="button"
            onClick={() => dismissNotification(notification.id)}
            aria-label="Dismiss notification"
            className="flex-shrink-0 p-0.5 rounded text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-default)] transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
