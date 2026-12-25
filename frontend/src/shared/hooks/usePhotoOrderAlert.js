import { useCallback, useEffect, useRef, useState } from 'react';
import axiosInstance from '@core/api/axios';
import { onNewPhotoOrder } from '@core/services/orderSocket';

const POLL_INTERVAL_MS = 30000;
const MAX_SEEN_IDS = 200;

const CONFIG = {
    seller: { tokenKey: 'auth_seller', endpoint: '/seller-photo-orders/pending-alerts' },
    admin: { tokenKey: 'auth_admin', endpoint: '/admin/photo-orders/pending-alerts' },
};

const seenKey = (role) => `photo_order_alerts_seen:${role}`;

function readSeen(role) {
    try {
        const ids = JSON.parse(localStorage.getItem(seenKey(role)) || '[]');
        return Array.isArray(ids) ? ids : [];
    } catch {
        return [];
    }
}

/**
 * Drives the "New Photo Order" popup + ringtone for sellers and admins.
 * The socket gives an instant alert; polling (plus focus/online/first load) catches
 * orders that arrived while the socket was suspended or the app was closed, e.g. when
 * the app is opened from the push notification.
 * An order keeps alerting until it is dismissed on this device.
 */
export function usePhotoOrderAlert(role, enabled) {
    const [alert, setAlert] = useState(null);
    const alertRef = useRef(null);
    // In-memory copy so a dismissed order can't ring again if localStorage is unavailable.
    const seenRef = useRef(new Set());
    const syncRef = useRef(null);

    const show = useCallback((order) => {
        alertRef.current = order;
        setAlert(order);
    }, []);

    useEffect(() => {
        const config = CONFIG[role];
        if (!enabled || !config) return undefined;

        let cancelled = false;
        let inFlight = false;
        seenRef.current = new Set(readSeen(role));

        const showIfNew = (order) => {
            // One popup at a time; the rest are picked up by the sync after dismissal.
            if (!order?._id || alertRef.current || seenRef.current.has(String(order._id))) return;
            show(order);
        };

        const sync = async () => {
            if (inFlight || alertRef.current) return;
            inFlight = true;
            try {
                const res = await axiosInstance.get(config.endpoint);
                if (cancelled) return;
                const orders = res.data?.results || res.data?.result;
                if (!Array.isArray(orders)) return;
                showIfNew(orders.find((o) => !seenRef.current.has(String(o._id))));
            } catch {
                // Best-effort: the next poll retries.
            } finally {
                inFlight = false;
            }
        };
        syncRef.current = sync;

        const unsubscribe = onNewPhotoOrder(() => localStorage.getItem(config.tokenKey), showIfNew);
        const onVisible = () => {
            if (document.visibilityState === 'visible') sync();
        };
        sync();
        const timer = setInterval(sync, POLL_INTERVAL_MS);
        window.addEventListener('focus', sync);
        window.addEventListener('online', sync);
        document.addEventListener('visibilitychange', onVisible);

        return () => {
            cancelled = true;
            syncRef.current = null;
            unsubscribe();
            clearInterval(timer);
            window.removeEventListener('focus', sync);
            window.removeEventListener('online', sync);
            document.removeEventListener('visibilitychange', onVisible);
            show(null);
        };
    }, [role, enabled, show]);

    const dismiss = useCallback(() => {
        const id = alertRef.current?._id;
        if (id) {
            seenRef.current.add(String(id));
            try {
                const ids = [...new Set([...readSeen(role), String(id)])].slice(-MAX_SEEN_IDS);
                localStorage.setItem(seenKey(role), JSON.stringify(ids));
            } catch {
                // ignore
            }
        }
        show(null);
        syncRef.current?.();
    }, [role, show]);

    return [alert, dismiss];
}
