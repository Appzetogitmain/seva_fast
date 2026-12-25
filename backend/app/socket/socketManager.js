/**
 * Socket.IO — order rooms, role rooms, JWT auth.
 */
import { verifySocketToken } from "./socketAuth.js";
import mongoose from "mongoose";
import Ticket from "../models/ticket.js";
import Seller from "../models/seller.js";
import Delivery from "../models/delivery.js";

let _io = null;

const deliverySockets = new Map();

export const initSocket = (io) => {
  _io = io;

  io.use((socket, next) => {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.query?.token ||
      null;
    if (!token) {
      socket.user = null;
      return next();
    }
    const user = verifySocketToken(token);
    if (!user) {
      return next(new Error("Unauthorized"));
    }
    socket.user = user;
    next();
  });

  io.on("connection", async (socket) => {
    const { id: userId, role } = socket.user || {};
    if (!userId) {
      return;
    }

    // A JWT stays valid until it expires even after the user logs out (no
    // server-side token blacklist), so a stale token could otherwise reopen
    // a socket and keep receiving order pushes post-logout. Gate seller and
    // delivery connections on the explicit isLoggedIn session flag (set on
    // login, cleared on logout) — fail open on a DB error so a transient
    // outage doesn't silently cut off legitimately logged-in users.
    if (role === "seller" || role === "delivery") {
      try {
        const Model = role === "delivery" ? Delivery : Seller;
        const doc = await Model.findById(userId).select("isLoggedIn").lean();
        if (!doc || doc.isLoggedIn !== true) {
          socket.disconnect(true);
          return;
        }
      } catch (err) {
        console.warn("[socket] isLoggedIn check failed, allowing connection:", err.message);
      }
    }

    if (role === "delivery") {
      const dId = userId.toString();
      deliverySockets.set(dId, socket.id);
      socket.join("delivery:online");
      socket.join(`delivery:${dId}`);
    }
    if (role === "seller") {
      socket.join(`seller:${userId}`);
    }
    if (role === "customer" || role === "user") {
      socket.join(`customer:${userId}`);
    }
    if (role === "admin") {
      socket.join("admin:orders");
      socket.join("admin:support");
      // Not joined by sub-admins: they only see photo orders from their own zones
      socket.join("admin:photo-orders");
    }
    // Bug 255: Sub-admins join their own room so they can be force-logged out
    if (role === "sub-admin") {
      socket.join(`subadmin:${userId}`);
      socket.join("admin:orders");
    }

    // Bug 255: Super admin can force-logout a specific sub-admin
    socket.on("admin:force-logout", ({ targetAdminId } = {}) => {
      if (socket.user?.role !== "admin") return; // Only super admin can do this
      if (!targetAdminId) return;
      if (_io) {
        _io.to(`subadmin:${targetAdminId}`).emit("admin:force-logout");
      }
    });

    socket.on("join_order", (orderId) => {
      if (!orderId || typeof orderId !== "string") return;
      socket.join(`order:${orderId}`);
    });

    socket.on("leave_order", (orderId) => {
      if (!orderId) return;
      socket.leave(`order:${orderId}`);
    });

    socket.on("join_photo_chat", (orderId) => {
      if (!orderId) return;
      socket.join(`photo_chat:${orderId}`);
    });

    socket.on("leave_photo_chat", (orderId) => {
      if (!orderId) return;
      socket.leave(`photo_chat:${orderId}`);
    });

    socket.on("join_ticket", async (ticketId) => {
      const raw = typeof ticketId === "string" ? ticketId.trim() : "";
      if (!raw || !mongoose.Types.ObjectId.isValid(raw)) return;

      if (socket.user?.role === "admin") {
        socket.join(`ticket:${raw}`);
        return;
      }

      try {
        const ticket = await Ticket.findById(raw).select("userId").lean();
        if (!ticket?.userId) return;
        if (ticket.userId.toString() !== userId.toString()) return;
        socket.join(`ticket:${raw}`);
      } catch {
        /* ignore */
      }
    });

    socket.on("leave_ticket", (ticketId) => {
      if (!ticketId) return;
      socket.leave(`ticket:${String(ticketId).trim()}`);
    });

    socket.on("register_delivery", (deliveryId) => {
      if (deliveryId && socket.user?.role === "delivery") {
        deliverySockets.set(deliveryId.toString(), socket.id);
      }
    });

    socket.on("disconnect", () => {
      for (const [id, sid] of deliverySockets.entries()) {
        if (sid === socket.id) {
          deliverySockets.delete(id);
          break;
        }
      }
    });
  });
};

export const getIO = () => {
  if (!_io) throw new Error("Socket.IO not initialized");
  return _io;
};

/**
 * Force-disconnects any live socket(s) for a seller/delivery user — called on
 * logout so an already-open app stops receiving order pushes/sounds
 * immediately, instead of waiting for a future reconnect to be rejected.
 */
export const disconnectUserSockets = (role, userId) => {
  if (!_io || !userId) return;
  const room =
    role === "delivery" ? `delivery:${userId}` : role === "seller" ? `seller:${userId}` : null;
  if (!room) return;
  try {
    _io.in(room).disconnectSockets(true);
  } catch (err) {
    console.warn("[socket] disconnectUserSockets failed:", err.message);
  }
};

export const notifyDeliveryPartners = (orderData) => {
  if (!_io) return;
  _io.to("delivery:online").emit("new_order_packed", orderData);
};
