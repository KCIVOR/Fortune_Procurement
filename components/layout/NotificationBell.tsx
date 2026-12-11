'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Bell, Check, Undo2, ChevronDown, Loader2 } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import {
  fetchMyNotifications,
  fetchUnreadNotificationCount,
  markNotificationRead,
  markNotificationUnread,
  markAllNotificationsRead,
  fetchNotificationDeliveryBaseline,
  fetchNotificationDeliveryPage,
} from '@/lib/notifications';
import { createNotificationDelivery, safeNotificationPath } from '@/lib/notification-delivery';
import type { Notification } from '@/types/database';
import CountBadge from '@/components/ui/CountBadge';

const TYPE_DOT: Record<string, string> = {
  action_required: 'bg-pq-warning-1000',
  approved:        'bg-pq-success-1000',
  rejected:        'bg-pq-danger-1000',
  info:            'bg-blue-400',
};

export default function NotificationBell() {
  const { profile } = useAuth();
  const router = useRouter();
  const currentUserId = useRef(profile?.id);
  currentUserId.current = profile?.id;

  const [open, setOpen]                     = useState(false);
  const [notifications, setNotifications]   = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount]       = useState(0);
  const [loading, setLoading]               = useState(false);
  const [loadingOlder, setLoadingOlder]     = useState(false);
  const [hasMore, setHasMore]               = useState(true);

  const containerRef = useRef<HTMLDivElement>(null);

  // Number of notifications to fetch per page
  const PAGE_SIZE = 20;

  // One recipient-scoped channel and fallback share arrival claims. Initial history is silent.
  useEffect(() => {
    const userId = profile?.id;
    if (!userId) return;
    let active = true;
    let initializing: Promise<void> | null = null;
    let countGeneration = 0;
    const toastIds = new Set<string>();
    setOpen(false);
    setNotifications([]);
    setUnreadCount(0);
    setLoading(false);
    setLoadingOlder(false);
    const delivery = createNotificationDelivery(userId, row => {
      if (!active || currentUserId.current !== userId) return;
      const id = `notification:${userId}:${row.id}`;
      toastIds.add(id);
      const path = safeNotificationPath(row.action_url);
      toast(row.title, {
        id, description: row.body, closeButton: true, duration: 8_000,
        icon: <Bell className="h-4 w-4 text-pq-primary-600" />,
        classNames: {
          toast: '!border-pq-neutral-200 !bg-pq-white !text-pq-neutral-900',
          description: '!text-pq-neutral-600 break-words [overflow-wrap:anywhere]',
          title: 'break-words [overflow-wrap:anywhere]',
          actionButton: '!bg-pq-primary-600 !text-white',
        },
        action: path ? { label: 'View', onClick: () => {
          if (!active || currentUserId.current !== userId) return;
          // Only explicit opening marks read; showing/closing a popup never does.
          void markNotificationRead(row.id).then(refreshCount).catch(() => {});
          toast.dismiss(id);
          setOpen(false);
          router.push(path);
        } } : undefined,
      });
    });
    const refreshCount = () => {
      const generation = ++countGeneration;
      return fetchUnreadNotificationCount(userId)
        .then(count => { if (active && currentUserId.current === userId && generation === countGeneration) setUnreadCount(count); })
        .catch(() => {});
    };
    const sync = async () => {
      try {
        if (!delivery.initialized) {
          if (!initializing) initializing = fetchNotificationDeliveryBaseline(userId)
            .then(rows => { if (active) delivery.initialize(rows); })
            .finally(() => { initializing = null; });
          await initializing;
        }
        if (active) await delivery.catchUp((since, after) => fetchNotificationDeliveryPage(userId, since, after));
      } catch { /* Retry on reconnect or the existing 30-second fallback. */ }
    };
    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        payload => {
          delivery.receive('INSERT', payload.new as Notification);
          void refreshCount();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        refreshCount
      )
      .subscribe(status => { if (status === 'SUBSCRIBED') void sync(); });

    void refreshCount();
    void sync();
    const interval = setInterval(() => { void refreshCount(); void sync(); }, 30_000);

    return () => {
      active = false;
      delivery.dispose();
      clearInterval(interval);
      toastIds.forEach(id => toast.dismiss(id));
      void supabase.removeChannel(channel);
    };
  }, [profile?.id, router]);

  // Close dropdown on outside click
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    
    if (open) {
      document.addEventListener('mousedown', handle);
      document.addEventListener('keydown', handleEscape);
      // Prevent body scroll when dropdown is open on mobile
      document.body.style.overflow = 'hidden';
    }
    
    return () => {
      document.removeEventListener('mousedown', handle);
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [open]);

  const loadNotifications = useCallback(async () => {
    if (!profile) return;
    setLoading(true);
    setHasMore(true);
    try {
      const [notifs, count] = await Promise.all([
        fetchMyNotifications(profile.id, PAGE_SIZE),
        fetchUnreadNotificationCount(profile.id),
      ]);
      if (currentUserId.current !== profile.id) return;
      setNotifications(notifs);
      setUnreadCount(count);

      // If we got fewer than PAGE_SIZE, there are no more notifications
      setHasMore(notifs.length >= PAGE_SIZE);
    } catch {
      // best-effort
    } finally {
      if (currentUserId.current === profile.id) setLoading(false);
    }
  }, [profile, PAGE_SIZE]);

  const loadOlderNotifications = useCallback(async () => {
    if (!profile || loadingOlder || !hasMore || notifications.length === 0) return;

    setLoadingOlder(true);
    try {
      // Get the oldest notification's timestamp as cursor
      const oldestNotification = notifications[notifications.length - 1];
      const olderNotifs = await fetchMyNotifications(
        profile.id,
        PAGE_SIZE,
        oldestNotification.created_at
      );
      if (currentUserId.current !== profile.id) return;

      if (olderNotifs.length === 0) {
        setHasMore(false);
        return;
      }

      // If we got fewer than PAGE_SIZE, no more older notifications
      if (olderNotifs.length < PAGE_SIZE) {
        setHasMore(false);
      }

      // Append older notifications to the list
      setNotifications(prev => [...prev, ...olderNotifs]);
    } catch {
      // best-effort
    } finally {
      if (currentUserId.current === profile.id) setLoadingOlder(false);
    }
  }, [profile, loadingOlder, hasMore, notifications, PAGE_SIZE]);

  const handleBellClick = () => {
    const next = !open;
    setOpen(next);
    if (next) loadNotifications();
  };

  const markOpenedNotificationRead = (notif: Notification) => {
    setOpen(false);
    if (notif.read) return;

    void markNotificationRead(notif.id)
      .then(() => {
        setNotifications(prev =>
          prev.map(n => (n.id === notif.id ? { ...n, read: true } : n))
        );
        setUnreadCount(prev => Math.max(0, prev - 1));
      })
      .catch(() => {
        // best-effort
      });
  };

  const handleMarkAsRead = async (notif: Notification, e: React.MouseEvent) => {
    e.stopPropagation(); // Prevent notification click
    if (notif.read) return; // Already read

    try {
      await markNotificationRead(notif.id);
      setNotifications(prev =>
        prev.map(n => (n.id === notif.id ? { ...n, read: true } : n))
      );
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch {
      // best-effort
    }
  };

  const handleMarkAsUnread = async (notif: Notification, e: React.MouseEvent) => {
    e.stopPropagation(); // Prevent notification click
    if (!notif.read) return; // Already unread

    try {
      await markNotificationUnread(notif.id);
      setNotifications(prev =>
        prev.map(n => (n.id === notif.id ? { ...n, read: false } : n))
      );
      setUnreadCount(prev => prev + 1);
    } catch {
      // best-effort
    }
  };

  const handleMarkAllAsRead = async () => {
    if (!profile || unreadCount === 0) return;

    try {
      await markAllNotificationsRead(profile.id);
      setNotifications(prev =>
        prev.map(n => ({ ...n, read: true }))
      );
      setUnreadCount(0);
    } catch {
      // best-effort
    }
  };

  if (!profile) return null;

  return (
    <div ref={containerRef} className="relative">
      {/* Bell trigger */}
      <button
        type="button"
        onClick={handleBellClick}
        aria-label="Notifications"
        aria-expanded={open}
        className="relative flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-md text-pq-neutral-500 hover:text-pq-neutral-900 hover:bg-pq-neutral-50 active:bg-pq-neutral-100 transition-colors"
      >
        <Bell className="w-4 h-4" />
        <CountBadge count={unreadCount} />
      </button>

      {/* Dropdown panel with backdrop on mobile */}
      {open && (
        <>
          {/* Mobile backdrop */}
          <div 
            className="fixed inset-0 bg-black/20 backdrop-blur-sm z-[90] sm:hidden"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          
          {/* Dropdown */}
          <div className="fixed sm:absolute right-2 sm:right-0 top-16 sm:top-full mt-0 sm:mt-2 w-[calc(100vw-1rem)] sm:w-96 max-w-[calc(100vw-1rem)] sm:max-w-md bg-white border border-pq-neutral-200 rounded-lg shadow-2xl z-[100] overflow-hidden">
            {/* Panel header */}
            <div className="px-4 py-3 border-b border-pq-neutral-200 bg-pq-neutral-50 sticky top-0 z-10">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-pq-neutral-500 uppercase tracking-wide">
                  Notifications
                </span>
                <div className="flex items-center gap-2">
                  {unreadCount > 0 && (
                    <>
                      <span className="text-[10px] font-semibold text-pq-primary-600 bg-pq-primary-50 border border-pq-primary-200 rounded-full px-2 py-0.5">
                        {unreadCount} unread
                      </span>
                      <button
                        type="button"
                        onClick={handleMarkAllAsRead}
                        className="text-[10px] font-semibold text-pq-primary-600 hover:text-pq-primary-700 hover:bg-pq-primary-50 border border-pq-primary-200 hover:border-pq-primary-300 rounded-full px-2 py-0.5 transition-colors"
                        title="Mark all as read"
                      >
                        Mark all read
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

          {/* Notification list */}
          <div className="max-h-[calc(100vh-8rem)] sm:max-h-[70vh] md:max-h-[500px] overflow-y-auto divide-y divide-pq-neutral-100">
            {loading ? (
              <div className="px-4 py-8 text-center text-xs text-pq-neutral-400">
                Loading…
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-10 flex flex-col items-center gap-2">
                <Bell className="w-7 h-7 text-pq-neutral-200" />
                <p className="text-sm text-pq-neutral-400">No notifications</p>
              </div>
            ) : (
              <>
                {notifications.map(notif => (
                  <div
                    key={notif.id}
                    className={`relative group ${
                      !notif.read ? 'bg-pq-primary-50/60' : 'bg-white'
                    }`}
                  >
                    {notif.action_url ? (
                      <Link
                        href={notif.action_url}
                        onClick={() => markOpenedNotificationRead(notif)}
                        className="block w-full text-left px-4 py-4 hover:bg-pq-neutral-50 active:bg-pq-neutral-100 transition-colors"
                      >
                        <NotificationRowBody notif={notif} />
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => markOpenedNotificationRead(notif)}
                        className="w-full text-left px-4 py-4 hover:bg-pq-neutral-50 active:bg-pq-neutral-100 transition-colors"
                      >
                        <NotificationRowBody notif={notif} />
                      </button>
                    )}
                    
                    {/* Mark as Read button - only show for unread notifications */}
                    {!notif.read && (
                      <button
                        type="button"
                        onClick={(e) => handleMarkAsRead(notif, e)}
                        className="absolute top-4 right-4 p-1.5 rounded-md text-pq-neutral-400 hover:text-pq-primary-600 hover:bg-pq-primary-50 border border-transparent hover:border-pq-primary-200 transition-colors opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto"
                        title="Mark as read"
                        aria-label="Mark as read"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {/* Mark as Unread button - only show for read notifications */}
                    {notif.read && (
                      <button
                        type="button"
                        onClick={(e) => handleMarkAsUnread(notif, e)}
                        className="absolute top-4 right-4 p-1.5 rounded-md text-pq-neutral-400 hover:text-pq-primary-600 hover:bg-pq-primary-50 border border-transparent hover:border-pq-primary-200 transition-colors opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto"
                        title="Mark as unread"
                        aria-label="Mark as unread"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                
                {/* Load older notifications button */}
                {hasMore && (
                  <div className="flex justify-center py-3 border-t border-pq-neutral-100">
                    <button
                      type="button"
                      onClick={loadOlderNotifications}
                      disabled={loadingOlder}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-pq-neutral-600 hover:text-pq-primary-600 bg-pq-neutral-50 hover:bg-pq-primary-50 border border-pq-neutral-200 rounded-md transition disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Load older notifications"
                    >
                      {loadingOlder ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Loading...
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          Load older notifications
                        </>
                      )}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        </>
      )}
    </div>
  );
}

function NotificationRowBody({ notif }: { notif: Notification }) {
  return (
    <div className="flex items-start gap-2.5">
      <span
        className={`mt-[5px] w-1.5 h-1.5 rounded-full shrink-0 ${
          !notif.read
            ? (TYPE_DOT[notif.type] ?? 'bg-pq-neutral-400')
            : 'bg-pq-neutral-200'
        }`}
      />
      <div className="flex-1 min-w-0 pr-8">
        <p className={`text-xs font-semibold truncate ${
          !notif.read ? 'text-pq-neutral-900' : 'text-pq-neutral-500'
        }`}>
          {notif.title}
        </p>
        <p className="text-xs text-pq-neutral-500 mt-0.5 line-clamp-2 leading-relaxed">
          {notif.body}
        </p>
        <p className="text-[10px] text-pq-neutral-400 mt-1">
          {formatDistanceToNow(new Date(notif.created_at), { addSuffix: true })}
        </p>
      </div>
    </div>
  );
}
