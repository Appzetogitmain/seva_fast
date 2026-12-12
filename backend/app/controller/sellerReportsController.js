import mongoose from "mongoose";
import Order from "../models/order.js";
import Transaction from "../models/transaction.js";
import Seller from "../models/seller.js";
import handleResponse from "../utils/helper.js";
import {
  sellerDeliveredOrderMatch,
  sellerOrderEarningAmount,
  sellerOrderRevenueAmount,
  sellerOrderCostAmount,
  sellerOrderProfitAmount,
  sellerOrderSellingPriceAmount,
  sellerOrderCommissionAmount,
  sellerOrderDeliveryEarningAmount,
  sellerOrderShippingChargeAmount,
  sellerOrderCommissionExemptFlag,
} from "../utils/sellerRevenue.js";
import { formatDate, formatTime } from "../utils/formatDate.js";

const roundMoney = (value) => Math.round(Number(value || 0) * 100) / 100;

/**
 * Resolve the report window from ?preset= or ?from=&to=.
 * Returns { from, to, preset, label } where `from` may be null for "all time".
 */
export function resolveReportRange(query = {}) {
  const preset = String(query.preset || "").trim() || "last_30_days";

  const startOfDay = (d) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  };
  const endOfDay = (d) => {
    const x = new Date(d);
    x.setHours(23, 59, 59, 999);
    return x;
  };
  const daysAgo = (n) => {
    const x = new Date();
    x.setDate(x.getDate() - n);
    return startOfDay(x);
  };

  const now = new Date();

  if (preset === "custom") {
    const rawFrom = query.from ? new Date(query.from) : null;
    const rawTo = query.to ? new Date(query.to) : null;
    const from = rawFrom && !Number.isNaN(rawFrom.getTime()) ? startOfDay(rawFrom) : null;
    const to = rawTo && !Number.isNaN(rawTo.getTime()) ? endOfDay(rawTo) : endOfDay(now);
    // Guard an inverted custom range instead of returning an empty report.
    if (from && to && from > to) {
      return { from: startOfDay(to), to: endOfDay(from), preset, label: "Custom range" };
    }
    return { from, to, preset, label: "Custom range" };
  }

  switch (preset) {
    case "today":
      return { from: startOfDay(now), to: endOfDay(now), preset, label: "Today" };
    case "yesterday": {
      const y = daysAgo(1);
      return { from: y, to: endOfDay(y), preset, label: "Yesterday" };
    }
    case "last_7_days":
      return { from: daysAgo(6), to: endOfDay(now), preset, label: "Last 7 days" };
    case "last_90_days":
      return { from: daysAgo(89), to: endOfDay(now), preset, label: "Last 90 days" };
    case "this_month":
      return {
        from: startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)),
        to: endOfDay(now),
        preset,
        label: "This month",
      };
    case "last_month": {
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const last = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: startOfDay(first), to: endOfDay(last), preset, label: "Last month" };
    }
    case "this_year":
      return {
        from: startOfDay(new Date(now.getFullYear(), 0, 1)),
        to: endOfDay(now),
        preset,
        label: "This year",
      };
    case "all_time":
      return { from: null, to: endOfDay(now), preset, label: "All time" };
    case "last_30_days":
    default:
      return { from: daysAgo(29), to: endOfDay(now), preset: "last_30_days", label: "Last 30 days" };
  }
}

// Orders are attributed to the date they were delivered (same field the
// dashboard/earnings aggregations already use as the revenue date).
const revenueDateFilter = ({ from, to }) => {
  const clause = {};
  if (from) clause.$gte = from;
  if (to) clause.$lte = to;
  return Object.keys(clause).length ? { revenueDate: clause } : {};
};

const emptyTotals = () => ({
  orderCount: 0,
  totalSales: 0,
  purchaseValue: 0,
  commission: 0,
  deliveryEarning: 0,
  shippingCharge: 0,
  payout: 0,
  netProfit: 0,
});

const normalizeTotals = (raw) => {
  if (!raw) return emptyTotals();
  return {
    orderCount: Number(raw.orderCount || 0),
    totalSales: roundMoney(raw.totalSales),
    purchaseValue: roundMoney(raw.purchaseValue),
    commission: roundMoney(raw.commission),
    deliveryEarning: roundMoney(raw.deliveryEarning),
    shippingCharge: roundMoney(raw.shippingCharge),
    payout: roundMoney(raw.payout),
    netProfit: roundMoney(raw.netProfit),
  };
};

const totalsGroupStage = {
  $group: {
    _id: null,
    orderCount: { $sum: 1 },
    totalSales: { $sum: sellerOrderRevenueAmount() },
    purchaseValue: { $sum: sellerOrderCostAmount() },
    commission: { $sum: sellerOrderCommissionAmount() },
    deliveryEarning: { $sum: sellerOrderDeliveryEarningAmount() },
    shippingCharge: { $sum: sellerOrderShippingChargeAmount() },
    payout: { $sum: sellerOrderEarningAmount() },
    netProfit: { $sum: sellerOrderProfitAmount() },
  },
};

/* ===============================
   GET SELLER REPORTS
   Sales / Purchase / Profit & Loss / Bill-wise P&L / Transaction Ledger
================================ */
export const getSellerReports = async (req, res) => {
  try {
    const sellerId = req.user.id;
    const sellerOid = new mongoose.Types.ObjectId(sellerId);
    const range = resolveReportRange(req.query);
    const rangeMatch = revenueDateFilter(range);

    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);

    const [result] = await Order.aggregate([
      { $match: sellerDeliveredOrderMatch(sellerOid) },
      {
        $addFields: {
          revenueDate: {
            $ifNull: ["$deliveredAt", { $ifNull: ["$updatedAt", "$createdAt"] }],
          },
        },
      },
      { $match: rangeMatch },
      {
        $facet: {
          totals: [totalsGroupStage],
          // Day-by-day sales trend for the selected window.
          dailyTrend: [
            {
              $group: {
                _id: { $dateToString: { format: "%Y-%m-%d", date: "$revenueDate" } },
                orders: { $sum: 1 },
                sales: { $sum: sellerOrderRevenueAmount() },
                purchase: { $sum: sellerOrderCostAmount() },
                profit: { $sum: sellerOrderProfitAmount() },
              },
            },
            { $sort: { _id: 1 } },
          ],
          // Bill-wise rows — one line per delivered order.
          bills: [
            { $sort: { revenueDate: -1 } },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                orderId: 1,
                revenueDate: 1,
                customerName: { $ifNull: ["$address.name", "Customer"] },
                city: { $ifNull: ["$address.city", ""] },
                paymentMethod: { $ifNull: ["$payment.method", ""] },
                payoutStatus: { $ifNull: ["$settlementStatus.sellerPayout", "PENDING"] },
                itemCount: { $size: { $ifNull: ["$items", []] } },
                commissionExempt: sellerOrderCommissionExemptFlag(),
                sellingPrice: sellerOrderSellingPriceAmount(),
                totalSales: sellerOrderRevenueAmount(),
                purchaseValue: sellerOrderCostAmount(),
                commission: sellerOrderCommissionAmount(),
                deliveryEarning: sellerOrderDeliveryEarningAmount(),
                shippingCharge: sellerOrderShippingChargeAmount(),
                payout: sellerOrderEarningAmount(),
                netProfit: sellerOrderProfitAmount(),
              },
            },
          ],
          // Purchase report — cost of goods sold, grouped by product.
          purchaseByProduct: [
            { $unwind: { path: "$items", preserveNullAndEmptyArrays: false } },
            {
              $group: {
                _id: "$items.product",
                name: { $first: { $ifNull: ["$items.name", "Item"] } },
                variant: { $first: { $ifNull: ["$items.variantName", ""] } },
                quantity: { $sum: { $ifNull: ["$items.quantity", 0] } },
                purchaseValue: {
                  $sum: {
                    $multiply: [
                      { $ifNull: ["$items.costPrice", 0] },
                      { $ifNull: ["$items.quantity", 0] },
                    ],
                  },
                },
                salesValue: {
                  $sum: {
                    $multiply: [
                      { $ifNull: ["$items.price", 0] },
                      { $ifNull: ["$items.quantity", 0] },
                    ],
                  },
                },
              },
            },
            { $sort: { purchaseValue: -1 } },
            { $limit: limit },
          ],
        },
      },
    ]);

    const totals = normalizeTotals(result?.totals?.[0]);
    const netProfitMargin =
      totals.totalSales > 0
        ? Number(((totals.netProfit / totals.totalSales) * 100).toFixed(1))
        : 0;
    const avgOrderValue =
      totals.orderCount > 0 ? roundMoney(totals.totalSales / totals.orderCount) : 0;

    // Transaction ledger for the same window.
    const txnQuery = { user: sellerId, userModel: "Seller" };
    if (range.from || range.to) {
      txnQuery.createdAt = {};
      if (range.from) txnQuery.createdAt.$gte = range.from;
      if (range.to) txnQuery.createdAt.$lte = range.to;
    }
    const transactions = await Transaction.find(txnQuery)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate("order", "orderId")
      .lean();

    const seller = await Seller.findById(sellerId).select("bankDetails").lean();

    let ledgerCredit = 0;
    let ledgerDebit = 0;
    const ledger = transactions.map((t) => {
      const amount = Number(t.amount || 0);
      const isWithdrawal = t.type === "Withdrawal";
      if (isWithdrawal || amount < 0) ledgerDebit += Math.abs(amount);
      else ledgerCredit += amount;
      return {
        id: String(t.reference || t._id),
        _id: String(t._id),
        type: t.type,
        amount,
        direction: isWithdrawal || amount < 0 ? "debit" : "credit",
        status: t.status,
        date: formatDate(t.createdAt),
        time: formatTime(t.createdAt),
        createdAt: t.createdAt,
        party: isWithdrawal
          ? seller?.bankDetails?.bankName || "Bank Transfer"
          : "Customer",
        ref: t.order ? `#${t.order.orderId}` : String(t.reference || t._id),
        notes: t.notes || t.reason || "",
      };
    });

    const dailyTrend = (result?.dailyTrend || []).map((d) => ({
      date: d._id,
      orders: Number(d.orders || 0),
      sales: roundMoney(d.sales),
      purchase: roundMoney(d.purchase),
      profit: roundMoney(d.profit),
    }));

    const bills = (result?.bills || []).map((b) => ({
      orderId: b.orderId,
      date: b.revenueDate,
      customerName: b.customerName,
      city: b.city,
      paymentMethod: b.paymentMethod,
      payoutStatus: b.payoutStatus,
      itemCount: Number(b.itemCount || 0),
      commissionExempt: Boolean(b.commissionExempt),
      sellingPrice: roundMoney(b.sellingPrice),
      totalSales: roundMoney(b.totalSales),
      purchaseValue: roundMoney(b.purchaseValue),
      commission: roundMoney(b.commission),
      deliveryEarning: roundMoney(b.deliveryEarning),
      shippingCharge: roundMoney(b.shippingCharge),
      payout: roundMoney(b.payout),
      netProfit: roundMoney(b.netProfit),
    }));

    const purchaseRows = (result?.purchaseByProduct || []).map((p) => {
      const purchaseValue = roundMoney(p.purchaseValue);
      const salesValue = roundMoney(p.salesValue);
      return {
        productId: p._id ? String(p._id) : null,
        name: p.name,
        variant: p.variant,
        quantity: Number(p.quantity || 0),
        purchaseValue,
        salesValue,
        grossMargin: roundMoney(salesValue - purchaseValue),
        avgCost: p.quantity ? roundMoney(purchaseValue / p.quantity) : 0,
      };
    });

    return handleResponse(res, 200, "Reports fetched successfully", {
      range: {
        preset: range.preset,
        label: range.label,
        from: range.from ? range.from.toISOString() : null,
        to: range.to ? range.to.toISOString() : null,
      },
      summary: {
        ...totals,
        avgOrderValue,
        netProfitMargin,
      },
      salesReport: {
        totalSales: totals.totalSales,
        orderCount: totals.orderCount,
        avgOrderValue,
        trend: dailyTrend,
      },
      purchaseReport: {
        purchaseValue: totals.purchaseValue,
        itemLines: purchaseRows.length,
        rows: purchaseRows,
      },
      profitLoss: {
        // Revenue
        totalSales: totals.totalSales,
        deliveryEarning: totals.deliveryEarning,
        grossRevenue: roundMoney(totals.totalSales + totals.deliveryEarning),
        // Costs
        purchaseValue: totals.purchaseValue,
        commission: totals.commission,
        shippingCharge: totals.shippingCharge,
        totalCost: roundMoney(
          totals.purchaseValue + totals.commission + totals.shippingCharge,
        ),
        // Result
        payout: totals.payout,
        netProfit: totals.netProfit,
        netProfitMargin,
        trend: dailyTrend,
      },
      billWiseProfitLoss: {
        rows: bills,
        rowCount: bills.length,
        truncated: bills.length >= limit,
      },
      transactionLedger: {
        rows: ledger,
        totalCredit: roundMoney(ledgerCredit),
        totalDebit: roundMoney(ledgerDebit),
        netMovement: roundMoney(ledgerCredit - ledgerDebit),
        truncated: ledger.length >= limit,
      },
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
