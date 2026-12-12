import React, { useCallback, useEffect, useMemo, useState } from "react";
import Card from "@shared/components/ui/Card";
import PageHeader from "@shared/components/ui/PageHeader";
import Badge from "@shared/components/ui/Badge";
import Button from "@shared/components/ui/Button";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import {
  TrendingUp,
  ShoppingCart,
  PackageSearch,
  Scale,
  ReceiptText,
  BookOpenCheck,
  Download,
  RefreshCw,
  CalendarRange,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { sellerApi } from "../services/sellerApi";
import { exportToCSV } from "@/lib/exportUtils";

const RANGE_PRESETS = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "last_7_days", label: "Last 7 days" },
  { value: "last_30_days", label: "Last 30 days" },
  { value: "last_90_days", label: "Last 90 days" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "this_year", label: "This year" },
  { value: "all_time", label: "All time" },
  { value: "custom", label: "Custom" },
];

const REPORT_TABS = [
  { key: "sales", label: "Sales Report", icon: ShoppingCart },
  { key: "purchase", label: "Purchase Report", icon: PackageSearch },
  { key: "pnl", label: "Profit & Loss", icon: Scale },
  { key: "billwise", label: "Bill-wise P&L", icon: ReceiptText },
  { key: "ledger", label: "Transaction Ledger", icon: BookOpenCheck },
];

const money = (value) =>
  `₹${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const toInputDate = (date) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const shortDate = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" });
};

const payoutBadge = (status) => {
  const s = String(status || "").toUpperCase();
  if (s === "PAID" || s === "SETTLED" || s === "COMPLETED") return "success";
  if (s === "HELD" || s === "ON_HOLD") return "warning";
  if (s === "FAILED" || s === "REVERSED") return "error";
  return "gray";
};

const SummaryTile = ({ label, value, hint, icon: Icon, tone = "slate" }) => {
  const tones = {
    slate: "bg-slate-50 text-slate-600",
    emerald: "bg-emerald-50 text-emerald-600",
    amber: "bg-amber-50 text-amber-600",
    indigo: "bg-indigo-50 text-indigo-600",
    rose: "bg-rose-50 text-rose-600",
  };
  return (
    <Card className="h-full">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900 break-words">{value}</p>
          {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        </div>
        {Icon && (
          <div className={cn("shrink-0 rounded-lg p-2.5", tones[tone] || tones.slate)}>
            <Icon className="h-5 w-5" />
          </div>
        )}
      </div>
    </Card>
  );
};

const EmptyRow = ({ colSpan, message }) => (
  <tr>
    <td colSpan={colSpan} className="px-4 py-10 text-center text-sm text-slate-400">
      {message}
    </td>
  </tr>
);

const TableShell = ({ headers, children, className }) => (
  <div className={cn("overflow-x-auto", className)}>
    <table className="min-w-full text-sm">
      <thead>
        <tr className="border-b border-slate-200 bg-slate-50/60">
          {headers.map((h) => (
            <th
              key={h.label}
              className={cn(
                "whitespace-nowrap px-4 py-3 text-xs font-bold uppercase tracking-wide text-slate-500",
                h.align === "right" ? "text-right" : "text-left",
              )}
            >
              {h.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">{children}</tbody>
    </table>
  </div>
);

const PnlLine = ({ label, value, tone, strong, indent }) => (
  <div
    className={cn(
      "flex items-center justify-between gap-4 py-2.5",
      strong ? "border-t border-slate-200 pt-3" : "",
      indent ? "pl-4" : "",
    )}
  >
    <span className={cn("text-sm", strong ? "font-bold text-slate-900" : "text-slate-600")}>
      {label}
    </span>
    <span
      className={cn(
        "whitespace-nowrap text-sm tabular-nums",
        strong ? "font-bold" : "font-semibold",
        tone === "negative"
          ? "text-rose-600"
          : tone === "positive"
            ? "text-emerald-600"
            : "text-slate-900",
      )}
    >
      {value}
    </span>
  </div>
);

const Reports = () => {
  const today = useMemo(() => new Date(), []);
  const [preset, setPreset] = useState("last_30_days");
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 29);
    return toInputDate(d);
  });
  const [customTo, setCustomTo] = useState(() => toInputDate(new Date()));
  const [activeTab, setActiveTab] = useState("sales");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fetchReports = useCallback(
    async (showLoader = false) => {
      try {
        if (showLoader) setLoading(true);
        else setRefreshing(true);
        const params = { preset };
        if (preset === "custom") {
          if (!customFrom || !customTo) {
            toast.error("Pick both a start and an end date");
            return;
          }
          params.from = customFrom;
          params.to = customTo;
        }
        const res = await sellerApi.getReports(params);
        if (res.data?.success) setData(res.data.result);
        else toast.error(res.data?.message || "Failed to load reports");
      } catch (error) {
        console.error("Reports fetch error:", error);
        toast.error(error?.response?.data?.message || "Failed to load reports");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [preset, customFrom, customTo],
  );

  useEffect(() => {
    // Custom ranges reload only when Apply is pressed, so the two date inputs
    // don't fire a request halfway through being filled in.
    if (preset === "custom") return;
    fetchReports(true);
  }, [preset, fetchReports]);

  const summary = data?.summary || {};
  const salesReport = data?.salesReport || {};
  const purchaseReport = data?.purchaseReport || {};
  const profitLoss = data?.profitLoss || {};
  const billRows = data?.billWiseProfitLoss?.rows || [];
  const ledger = data?.transactionLedger || {};
  const ledgerRows = ledger.rows || [];

  const trend = useMemo(
    () =>
      (salesReport.trend || []).map((d) => ({
        ...d,
        name: shortDate(d.date),
      })),
    [salesReport.trend],
  );

  const handleExport = () => {
    const stamp = data?.range?.label || preset;
    if (activeTab === "sales") {
      if (!trend.length) return toast.info("Nothing to export for this range.");
      exportToCSV(
        trend.map((r) => ({
          date: r.date,
          orders: r.orders,
          sales: r.sales,
          purchase: r.purchase,
          profit: r.profit,
        })),
        `Sales_Report_${stamp}`,
        {
          date: "Date",
          orders: "Orders",
          sales: "Total Sales",
          purchase: "Purchase Value",
          profit: "Net Profit",
        },
      );
    } else if (activeTab === "purchase") {
      const rows = purchaseReport.rows || [];
      if (!rows.length) return toast.info("Nothing to export for this range.");
      exportToCSV(
        rows.map((r) => ({
          name: r.name,
          variant: r.variant || "",
          quantity: r.quantity,
          avgCost: r.avgCost,
          purchaseValue: r.purchaseValue,
          salesValue: r.salesValue,
          grossMargin: r.grossMargin,
        })),
        `Purchase_Report_${stamp}`,
        {
          name: "Product",
          variant: "Variant",
          quantity: "Qty Sold",
          avgCost: "Avg Cost",
          purchaseValue: "Purchase Value",
          salesValue: "Sales Value",
          grossMargin: "Gross Margin",
        },
      );
    } else if (activeTab === "pnl") {
      exportToCSV(
        [
          { line: "Total Sales", amount: profitLoss.totalSales || 0 },
          { line: "Delivery Earning", amount: profitLoss.deliveryEarning || 0 },
          { line: "Gross Revenue", amount: profitLoss.grossRevenue || 0 },
          { line: "Purchase Value (COGS)", amount: -(profitLoss.purchaseValue || 0) },
          { line: "Platform Commission", amount: -(profitLoss.commission || 0) },
          { line: "Shipping Charges", amount: -(profitLoss.shippingCharge || 0) },
          { line: "Total Cost", amount: -(profitLoss.totalCost || 0) },
          { line: "Net Profit", amount: profitLoss.netProfit || 0 },
        ],
        `Profit_And_Loss_${stamp}`,
        { line: "Line Item", amount: "Amount" },
      );
    } else if (activeTab === "billwise") {
      if (!billRows.length) return toast.info("Nothing to export for this range.");
      exportToCSV(
        billRows.map((r) => ({
          orderId: r.orderId,
          date: toInputDate(r.date),
          customerName: r.customerName,
          sellingPrice: r.sellingPrice,
          purchaseValue: r.purchaseValue,
          commission: r.commission,
          shippingCharge: r.shippingCharge,
          deliveryEarning: r.deliveryEarning,
          payout: r.payout,
          netProfit: r.netProfit,
          payoutStatus: r.payoutStatus,
        })),
        `Bill_Wise_Profit_Loss_${stamp}`,
        {
          orderId: "Order ID",
          date: "Date",
          customerName: "Customer",
          sellingPrice: "Selling Price",
          purchaseValue: "Purchase Value",
          commission: "Commission",
          shippingCharge: "Shipping",
          deliveryEarning: "Delivery Earning",
          payout: "Payout",
          netProfit: "Net Profit",
          payoutStatus: "Payout Status",
        },
      );
    } else {
      if (!ledgerRows.length) return toast.info("Nothing to export for this range.");
      exportToCSV(
        ledgerRows.map((r) => ({
          id: r.id,
          date: r.date,
          time: r.time,
          type: r.type,
          direction: r.direction,
          amount: r.amount,
          status: r.status,
          party: r.party,
          ref: r.ref,
          notes: r.notes,
        })),
        `Transaction_Ledger_${stamp}`,
        {
          id: "Transaction ID",
          date: "Date",
          time: "Time",
          type: "Type",
          direction: "Dr/Cr",
          amount: "Amount",
          status: "Status",
          party: "Party",
          ref: "Reference",
          notes: "Notes",
        },
      );
    }
    toast.success("Report downloaded");
  };

  return (
    <div className="ds-section-spacing">
      <PageHeader
        title="Reports"
        description="Sales, purchase, profit & loss and ledger reports for your store."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => fetchReports(false)}
              disabled={loading || refreshing}
            >
              <RefreshCw className={cn("mr-2 h-4 w-4", refreshing && "animate-spin")} />
              Refresh
            </Button>
            <Button onClick={handleExport} disabled={loading}>
              <Download className="mr-2 h-4 w-4" />
              Export CSV
            </Button>
          </div>
        }
      />

      {/* Report Filters — date range presets + custom range */}
      <Card
        title="Report Filters"
        subtitle={
          data?.range
            ? `${data.range.label}${
                data.range.from
                  ? ` · ${shortDate(data.range.from)} → ${shortDate(data.range.to)}`
                  : ""
              }`
            : "Choose a date range"
        }
        headerAction={<CalendarRange className="h-5 w-5 text-slate-400" />}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {RANGE_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setPreset(p.value)}
                className={cn(
                  "rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors",
                  preset === p.value
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {preset === "custom" && (
            <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:flex-row sm:items-end">
              <label className="flex-1">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                  From
                </span>
                <input
                  type="date"
                  value={customFrom}
                  max={toInputDate(today)}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
                />
              </label>
              <label className="flex-1">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                  To
                </span>
                <input
                  type="date"
                  value={customTo}
                  max={toInputDate(today)}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
                />
              </label>
              <Button onClick={() => fetchReports(true)} disabled={loading} className="sm:w-auto">
                Apply
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* Headline numbers for the selected range */}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryTile
          label="Total Sales"
          value={money(summary.totalSales)}
          hint={`${Number(summary.orderCount || 0).toLocaleString("en-IN")} delivered orders`}
          icon={ShoppingCart}
          tone="indigo"
        />
        <SummaryTile
          label="Net Profit"
          value={money(summary.netProfit)}
          hint={`${summary.netProfitMargin ?? 0}% margin`}
          icon={TrendingUp}
          tone={Number(summary.netProfit || 0) < 0 ? "rose" : "emerald"}
        />
        <SummaryTile
          label="Purchase Value"
          value={money(summary.purchaseValue)}
          hint="Cost of goods sold"
          icon={PackageSearch}
          tone="amber"
        />
        <SummaryTile
          label="Avg Order Value"
          value={money(summary.avgOrderValue)}
          hint="Per delivered order"
          icon={Scale}
          tone="slate"
        />
      </div>

      {/* Report tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-px">
        {REPORT_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={cn(
              "flex items-center gap-2 rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors",
              activeTab === tab.key
                ? "border-slate-900 text-slate-900"
                : "border-transparent text-slate-500 hover:text-slate-700",
            )}
          >
            <tab.icon className="h-4 w-4" />
            <span className="whitespace-nowrap">{tab.label}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <Card>
          <div className="py-16 text-center text-sm font-semibold text-slate-500">
            Loading reports{"…"}
          </div>
        </Card>
      ) : (
        <>
          {activeTab === "sales" && (
            <div className="space-y-6">
              <Card title="Sales Trend" subtitle="Sales value per day in the selected range">
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trend} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="reportSales" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: "#64748b" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#64748b" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip formatter={(v, n) => [money(v), n]} />
                      <Area
                        type="monotone"
                        dataKey="sales"
                        name="Sales"
                        stroke="#6366f1"
                        strokeWidth={2}
                        fill="url(#reportSales)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <Card title="Sales Report" subtitle="Day-wise sales breakdown">
                <TableShell
                  headers={[
                    { label: "Date" },
                    { label: "Orders", align: "right" },
                    { label: "Total Sales", align: "right" },
                    { label: "Purchase Value", align: "right" },
                    { label: "Net Profit", align: "right" },
                  ]}
                >
                  {trend.length === 0 ? (
                    <EmptyRow colSpan={5} message="No delivered orders in this range." />
                  ) : (
                    trend.map((row) => (
                      <tr key={row.date} className="hover:bg-slate-50/60">
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">
                          {row.name}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                          {row.orders}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                          {money(row.sales)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-amber-700">
                          {money(row.purchase)}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right tabular-nums font-semibold",
                            Number(row.profit) < 0 ? "text-rose-600" : "text-emerald-600",
                          )}
                        >
                          {money(row.profit)}
                        </td>
                      </tr>
                    ))
                  )}
                </TableShell>
              </Card>
            </div>
          )}

          {activeTab === "purchase" && (
            <Card
              title="Purchase Report"
              subtitle={`Cost of goods sold · ${money(purchaseReport.purchaseValue)} across ${
                purchaseReport.itemLines || 0
              } product lines`}
            >
              <TableShell
                headers={[
                  { label: "Product" },
                  { label: "Qty Sold", align: "right" },
                  { label: "Avg Cost", align: "right" },
                  { label: "Purchase Value", align: "right" },
                  { label: "Sales Value", align: "right" },
                  { label: "Gross Margin", align: "right" },
                ]}
              >
                {(purchaseReport.rows || []).length === 0 ? (
                  <EmptyRow colSpan={6} message="No purchases recorded in this range." />
                ) : (
                  purchaseReport.rows.map((row, idx) => (
                    <tr key={`${row.productId || row.name}-${idx}`} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{row.name}</p>
                        {row.variant && <p className="text-xs text-slate-500">{row.variant}</p>}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {row.quantity}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {money(row.avgCost)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold text-amber-700">
                        {money(row.purchaseValue)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-900">
                        {money(row.salesValue)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-3 text-right tabular-nums font-semibold",
                          Number(row.grossMargin) < 0 ? "text-rose-600" : "text-emerald-600",
                        )}
                      >
                        {money(row.grossMargin)}
                      </td>
                    </tr>
                  ))
                )}
              </TableShell>
            </Card>
          )}

          {activeTab === "pnl" && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
              <Card
                title="Profit & Loss Statement"
                subtitle={data?.range?.label}
                className="lg:col-span-2"
              >
                <div className="divide-y divide-slate-100">
                  <div className="pb-2">
                    <p className="pb-1 text-xs font-bold uppercase tracking-wide text-slate-400">
                      Revenue
                    </p>
                    <PnlLine label="Total Sales" value={money(profitLoss.totalSales)} indent />
                    <PnlLine
                      label="Delivery Earning"
                      value={money(profitLoss.deliveryEarning)}
                      indent
                    />
                    <PnlLine
                      label="Gross Revenue"
                      value={money(profitLoss.grossRevenue)}
                      strong
                      tone="positive"
                    />
                  </div>
                  <div className="py-2">
                    <p className="pb-1 pt-2 text-xs font-bold uppercase tracking-wide text-slate-400">
                      Costs
                    </p>
                    <PnlLine
                      label="Purchase Value (COGS)"
                      value={money(profitLoss.purchaseValue)}
                      tone="negative"
                      indent
                    />
                    <PnlLine
                      label="Platform Commission"
                      value={money(profitLoss.commission)}
                      tone="negative"
                      indent
                    />
                    <PnlLine
                      label="Shipping Charges"
                      value={money(profitLoss.shippingCharge)}
                      tone="negative"
                      indent
                    />
                    <PnlLine
                      label="Total Cost"
                      value={money(profitLoss.totalCost)}
                      strong
                      tone="negative"
                    />
                  </div>
                  <div className="pt-2">
                    <PnlLine
                      label="Net Profit"
                      value={money(profitLoss.netProfit)}
                      strong
                      tone={Number(profitLoss.netProfit || 0) < 0 ? "negative" : "positive"}
                    />
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-sm text-slate-600">Net Profit Margin</span>
                      <Badge
                        variant={Number(profitLoss.netProfitMargin || 0) < 0 ? "error" : "success"}
                      >
                        {profitLoss.netProfitMargin ?? 0}%
                      </Badge>
                    </div>
                  </div>
                </div>
              </Card>

              <Card
                title="Sales vs Purchase vs Profit"
                subtitle="Day-wise comparison"
                className="lg:col-span-3"
              >
                <div className="h-80 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={trend} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: "#64748b" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#64748b" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip formatter={(v, n) => [money(v), n]} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="sales" name="Sales" fill="#6366f1" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="purchase" name="Purchase" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="profit" name="Net Profit" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>
            </div>
          )}

          {activeTab === "billwise" && (
            <Card
              title="Bill-wise Profit & Loss"
              subtitle={`${billRows.length} order${billRows.length === 1 ? "" : "s"}${
                data?.billWiseProfitLoss?.truncated ? " (most recent shown)" : ""
              }`}
            >
              <TableShell
                headers={[
                  { label: "Order" },
                  { label: "Date" },
                  { label: "Customer" },
                  { label: "Selling Price", align: "right" },
                  { label: "Purchase", align: "right" },
                  { label: "Commission", align: "right" },
                  { label: "Shipping", align: "right" },
                  { label: "Delivery Earning", align: "right" },
                  { label: "Payout", align: "right" },
                  { label: "Net Profit", align: "right" },
                  { label: "Payout Status" },
                ]}
              >
                {billRows.length === 0 ? (
                  <EmptyRow colSpan={11} message="No delivered orders in this range." />
                ) : (
                  billRows.map((row) => (
                    <tr key={row.orderId} className="hover:bg-slate-50/60">
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-900">
                        #{row.orderId}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                        {shortDate(row.date)}
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-slate-900">{row.customerName}</p>
                        {row.city && <p className="text-xs text-slate-500">{row.city}</p>}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-900">
                        {money(row.sellingPrice)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-amber-700">
                        {money(row.purchaseValue)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {row.commissionExempt ? (
                          <Badge variant="success">0% plan</Badge>
                        ) : (
                          money(row.commission)
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {money(row.shippingCharge)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {money(row.deliveryEarning)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                        {money(row.payout)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-3 text-right tabular-nums font-bold",
                          Number(row.netProfit) < 0 ? "text-rose-600" : "text-emerald-600",
                        )}
                      >
                        {money(row.netProfit)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <Badge variant={payoutBadge(row.payoutStatus)}>{row.payoutStatus}</Badge>
                      </td>
                    </tr>
                  ))
                )}
              </TableShell>
            </Card>
          )}

          {activeTab === "ledger" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                <SummaryTile
                  label="Total Credit"
                  value={money(ledger.totalCredit)}
                  hint="Money in"
                  tone="emerald"
                />
                <SummaryTile
                  label="Total Debit"
                  value={money(ledger.totalDebit)}
                  hint="Money out"
                  tone="rose"
                />
                <SummaryTile
                  label="Net Movement"
                  value={money(ledger.netMovement)}
                  hint={"Credit − Debit"}
                  tone={Number(ledger.netMovement || 0) < 0 ? "rose" : "indigo"}
                />
              </div>

              <Card
                title="Transaction Ledger"
                subtitle={`${ledgerRows.length} entr${ledgerRows.length === 1 ? "y" : "ies"}${
                  ledger.truncated ? " (most recent shown)" : ""
                }`}
              >
                <TableShell
                  headers={[
                    { label: "Date" },
                    { label: "Type" },
                    { label: "Party" },
                    { label: "Reference" },
                    { label: "Dr/Cr" },
                    { label: "Amount", align: "right" },
                    { label: "Status" },
                  ]}
                >
                  {ledgerRows.length === 0 ? (
                    <EmptyRow colSpan={7} message="No transactions in this range." />
                  ) : (
                    ledgerRows.map((row) => (
                      <tr key={row._id} className="hover:bg-slate-50/60">
                        <td className="whitespace-nowrap px-4 py-3">
                          <p className="font-medium text-slate-900">{row.date}</p>
                          <p className="text-xs text-slate-500">{row.time}</p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-slate-700">{row.type}</td>
                        <td className="px-4 py-3 text-slate-600">{row.party}</td>
                        <td className="px-4 py-3 text-xs text-slate-500">{row.ref}</td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge variant={row.direction === "debit" ? "error" : "success"}>
                            {row.direction === "debit" ? "Dr" : "Cr"}
                          </Badge>
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right tabular-nums font-semibold",
                            row.direction === "debit" ? "text-rose-600" : "text-emerald-600",
                          )}
                        >
                          {money(Math.abs(Number(row.amount || 0)))}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge
                            variant={
                              row.status === "Settled"
                                ? "success"
                                : row.status === "Pending" || row.status === "Processing"
                                  ? "warning"
                                  : "gray"
                            }
                          >
                            {row.status}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  )}
                </TableShell>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default Reports;
