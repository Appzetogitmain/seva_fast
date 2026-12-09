import React, { useEffect, useMemo, useState } from 'react';
import Card from '@shared/components/ui/Card';
import Badge from '@shared/components/ui/Badge';
import PageHeader from '@shared/components/ui/PageHeader';
import { useToast } from '@shared/components/ui/Toast';
import {
    HiOutlineChatBubbleLeftRight,
    HiOutlineExclamationTriangle,
    HiOutlineArrowPath,
    HiOutlineCloudArrowUp,
    HiOutlineCheckBadge,
    HiOutlineCurrencyRupee,
} from 'react-icons/hi2';
import { adminApi } from '../services/adminApi';

// Meta review state — this, not the local source, decides whether a
// template can actually be sent to customers.
const META_STATUS_VARIANT = {
    APPROVED: 'success',
    PENDING: 'warning',
    REJECTED: 'danger',
    PAUSED: 'warning',
    DISABLED: 'danger',
    NOT_SUBMITTED: 'gray',
};

const META_STATUS_LABEL = {
    APPROVED: 'Approved',
    PENDING: 'In review',
    REJECTED: 'Rejected',
    PAUSED: 'Paused',
    DISABLED: 'Disabled',
    NOT_SUBMITTED: 'Not submitted',
};

/**
 * Meta bills per message DELIVERED, by template category — creating or
 * approving a template is free, so the cost an admin should weigh is which
 * category they send on, and to how many people.
 *
 * MARKETING is the paid, expensive one: promotions and campaigns. UTILITY
 * (order/wallet/plan updates the customer asked for by transacting) is
 * billed at a lower rate, and SERVICE replies inside the customer-initiated
 * 24h window are free. Exact rates vary by country and change over time —
 * WhatsApp Manager > Billing has the live rate card — so we label relative
 * cost rather than quoting a number that would silently go stale.
 */
const CATEGORY_COST = {
    MARKETING: {
        variant: 'danger',
        badge: 'Expensive',
        note: 'Billed at the highest rate. Charged per recipient, so a campaign to every customer is the costliest thing this panel can do.',
    },
    UTILITY: {
        variant: 'success',
        badge: 'Lower cost',
        note: 'Billed at a lower rate than marketing. Triggered one at a time by a real order or wallet event.',
    },
    AUTHENTICATION: {
        variant: 'warning',
        badge: 'Low cost',
        note: 'Billed at the authentication rate, for one-time passcodes.',
    },
};

const SAMPLE_VARS = {
    name: 'Priya',
    orderNumber: 'ORD10234',
    amount: 'Rs. 1,249',
    status: 'cancelled',
    direction: 'credited to',
    reason: 'Return refund for order #ORD10234',
    balance: 'Rs. 2,499',
    planName: 'Gold',
    validityDays: '365',
    expiryDate: '17 Aug 2027',
    features: 'Free Delivery, 5% Cashback',
    couponCode: 'BDAY20',
    discount: '20% off',
    validTill: '31 Dec 2026',
    message: 'Our biggest sale of the year is live with up to 50% off.',
};

function renderPreview(text) {
    return text.replace(/\{(\w+)\}/g, (match, key) => (SAMPLE_VARS[key] !== undefined ? SAMPLE_VARS[key] : match));
}

const TemplateCard = ({ template, onSave, onReset, onSubmit, savingType }) => {
    // The draft is what an admin is editing; template.text is the copy Meta
    // has approved and customers actually receive.
    const initialText = template.draftText || template.text;
    const [text, setText] = useState(initialText);
    const isDirty = text !== initialText;
    const isSaving = savingType === template.messageType;
    const metaStatus = template.metaStatus || 'NOT_SUBMITTED';
    const cost = CATEGORY_COST[template.metaCategory];
    const isLive = metaStatus === 'APPROVED' && !template.hasPendingEdit;

    useEffect(() => {
        setText(template.draftText || template.text);
    }, [template.draftText, template.text]);

    return (
        <Card className="ds-card-standard space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                    <h3 className="ds-h4 text-slate-900">{template.label}</h3>
                    <p className="ds-caption text-slate-400 mt-0.5">
                        Variables: {template.variables.map((v) => `{${v}}`).join(', ')}
                    </p>
                    <p className="ds-caption text-slate-400 mt-0.5">
                        Meta template: <span className="font-mono">{template.metaTemplateName}</span> · {template.metaCategory}
                    </p>
                    {cost && (
                        <p className="ds-caption text-slate-400 mt-0.5">{cost.note}</p>
                    )}
                    {template.messageType === 'birthday_wish' && (
                        <p className="ds-caption text-slate-400 mt-0.5">
                            Sent when no birthday coupon could be issued. When one is issued, the separate
                            "Birthday Wish (with coupon)" template is used instead.
                        </p>
                    )}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    {cost && (
                        <Badge
                            variant={cost.variant}
                            className="text-[9px] font-black uppercase"
                            title={cost.note}
                        >
                            {cost.badge}
                        </Badge>
                    )}
                    <Badge
                        variant={META_STATUS_VARIANT[metaStatus] || 'gray'}
                        className="text-[9px] font-black uppercase"
                    >
                        {META_STATUS_LABEL[metaStatus] || metaStatus}
                    </Badge>
                </div>
            </div>

            {template.metaRejectedReason && (
                <div className="rounded-xl bg-rose-50 px-3 py-2.5">
                    <p className="text-[10px] font-black uppercase tracking-widest text-rose-500 mb-1">
                        Rejected by Meta
                    </p>
                    <p className="ds-body text-rose-800">{template.metaRejectedReason}</p>
                </div>
            )}

            {template.hasPendingEdit && (
                <div className="rounded-xl bg-amber-50 px-3 py-2.5">
                    <p className="ds-caption text-amber-800">
                        This draft has not been approved yet. Customers still receive the previously approved
                        copy until Meta approves it.
                    </p>
                </div>
            )}

            <textarea
                rows={3}
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="ds-textarea w-full resize-none"
                maxLength={1024}
            />

            <div className="rounded-xl bg-slate-50 px-3 py-2.5">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">Preview</p>
                <p className="ds-body text-slate-700">{renderPreview(text)}</p>
            </div>

            {isLive && (
                <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-emerald-600">
                    <HiOutlineCheckBadge className="h-3.5 w-3.5" />
                    Live — this is what customers receive
                </div>
            )}

            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={() => onReset(template.messageType)}
                    disabled={template.source !== 'database' || isSaving}
                    className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-rose-500 disabled:opacity-30 disabled:hover:text-slate-400"
                >
                    <HiOutlineArrowPath className="h-3.5 w-3.5" />
                    Reset to Default
                </button>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => onSave(template.messageType, text)}
                        disabled={!isDirty || !text.trim() || isSaving}
                        className="ds-btn ds-btn-md bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-40"
                    >
                        {isSaving ? 'Saving...' : 'Save Draft'}
                    </button>
                    <button
                        type="button"
                        onClick={() => onSubmit(template.messageType)}
                        disabled={isDirty || isSaving || metaStatus === 'PENDING'}
                        title={
                            isDirty
                                ? 'Save the draft first'
                                : metaStatus === 'PENDING'
                                  ? 'Already awaiting Meta review'
                                  : 'Submit this copy to Meta for approval'
                        }
                        className="ds-btn ds-btn-md bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                        {metaStatus === 'PENDING' ? 'In Review' : 'Submit to Meta'}
                    </button>
                </div>
            </div>
        </Card>
    );
};

const WhatsAppTemplates = () => {
    const { showToast } = useToast();
    const [configStatus, setConfigStatus] = useState(null);
    const [templates, setTemplates] = useState([]);
    const [isLoading, setIsLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [savingType, setSavingType] = useState(null);
    const [isSyncing, setIsSyncing] = useState(false);

    const fetchAll = async () => {
        setIsLoading(true);
        setLoadError('');

        // Independent settles — templates and config-status are unrelated;
        // one failing must never blank out data the other already fetched.
        const [templatesResult, statusResult] = await Promise.allSettled([
            adminApi.getWhatsAppTemplates(),
            adminApi.getWhatsAppConfigStatus(),
        ]);

        if (templatesResult.status === 'fulfilled' && templatesResult.value.data.success) {
            // handleResponse (backend/app/utils/helper.js) puts array payloads under
            // `results` (plural) and object payloads under `result` (singular) —
            // listEffectiveTemplates() returns an array, so it's `results` here.
            setTemplates(templatesResult.value.data.results || []);
        } else if (templatesResult.status === 'rejected') {
            const message = templatesResult.reason?.response?.data?.message || 'Failed to load WhatsApp templates';
            setLoadError(message);
            showToast(message, 'error');
        }

        if (statusResult.status === 'fulfilled' && statusResult.value.data.success) {
            setConfigStatus(statusResult.value.data.result);
        } else if (statusResult.status === 'rejected') {
            showToast(statusResult.reason?.response?.data?.message || 'Failed to load WhatsApp config status', 'error');
        }

        setIsLoading(false);
    };

    useEffect(() => {
        fetchAll();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleSave = async (messageType, text) => {
        try {
            setSavingType(messageType);
            await adminApi.updateWhatsAppTemplate(messageType, { text });
            showToast('Template saved', 'success');
            await fetchAll();
        } catch (error) {
            showToast(error?.response?.data?.message || 'Failed to save template', 'error');
        } finally {
            setSavingType(null);
        }
    };

    const handleReset = async (messageType) => {
        try {
            setSavingType(messageType);
            await adminApi.resetWhatsAppTemplate(messageType);
            showToast('Template reset to default', 'success');
            await fetchAll();
        } catch (error) {
            showToast(error?.response?.data?.message || 'Failed to reset template', 'error');
        } finally {
            setSavingType(null);
        }
    };

    const handleSubmit = async (messageType) => {
        try {
            setSavingType(messageType);
            await adminApi.submitWhatsAppTemplate(messageType, { language: 'en' });
            showToast('Submitted to Meta. Approval usually takes a few minutes to a day.', 'success');
            await fetchAll();
        } catch (error) {
            showToast(error?.response?.data?.message || 'Failed to submit template to Meta', 'error');
        } finally {
            setSavingType(null);
        }
    };

    const handleSyncAll = async () => {
        try {
            setIsSyncing(true);
            await adminApi.syncWhatsAppTemplates();
            showToast('Approval status refreshed from Meta', 'success');
            await fetchAll();
        } catch (error) {
            showToast(error?.response?.data?.message || 'Failed to sync templates from Meta', 'error');
        } finally {
            setIsSyncing(false);
        }
    };

    const handleSubmitAll = async () => {
        try {
            setIsSyncing(true);
            await adminApi.submitAllWhatsAppTemplates({ language: 'en' });
            showToast('All templates submitted to Meta for approval', 'success');
            await fetchAll();
        } catch (error) {
            showToast(error?.response?.data?.message || 'Failed to submit templates', 'error');
        } finally {
            setIsSyncing(false);
        }
    };

    const configWarning = useMemo(() => {
        if (!configStatus) return null;
        if (!configStatus.enabled) {
            return 'WhatsApp sending is currently disabled (WHATSAPP_ENABLED=false). Templates below are editable, but no messages will send until it is enabled.';
        }
        if (!configStatus.configured) {
            return 'WhatsApp is enabled but not fully configured (missing META_WA_ACCESS_TOKEN or META_WA_PHONE_NUMBER_ID). Sends will fail until they are set.';
        }
        if (!configStatus.canManageTemplates) {
            return 'META_WA_BUSINESS_ACCOUNT_ID is not set, so templates cannot be submitted to or synced from Meta.';
        }
        if (!configStatus.webhookConfigured) {
            return 'The Meta status webhook is not configured (META_WA_APP_SECRET / META_WA_WEBHOOK_VERIFY_TOKEN), so delivered and read receipts will not be recorded.';
        }
        return null;
    }, [configStatus]);

    return (
        <div className="ds-section-spacing">
            <PageHeader
                title="WhatsApp Templates"
                description="Automated messages for order events, wallet, plans and birthdays. Meta must approve each template before it can be sent, so edits go live only after approval. Approving templates is free; Meta charges per message delivered."
                badge={
                    <Badge variant="success" className="ds-badge ds-badge-success">
                        Meta Cloud API
                    </Badge>
                }
                actions={
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={handleSyncAll}
                            disabled={isSyncing || !configStatus?.canManageTemplates}
                            className="ds-btn ds-btn-md bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-40 flex items-center gap-1.5"
                        >
                            <HiOutlineArrowPath className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
                            Refresh Status
                        </button>
                        <button
                            type="button"
                            onClick={handleSubmitAll}
                            disabled={isSyncing || !configStatus?.canManageTemplates}
                            className="ds-btn ds-btn-md bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5"
                        >
                            <HiOutlineCloudArrowUp className="h-4 w-4" />
                            Submit All
                        </button>
                    </div>
                }
            />

            {configWarning && (
                <Card className="ds-card-compact bg-amber-50 border-amber-100">
                    <div className="flex gap-3 items-start">
                        <HiOutlineExclamationTriangle className="ds-icon-lg text-amber-600 flex-shrink-0" />
                        <p className="ds-body text-amber-800">{configWarning}</p>
                    </div>
                </Card>
            )}

            {/* What actually costs money, so an admin can see it before sending. */}
            <Card className="ds-card-compact">
                <div className="flex gap-3 items-start">
                    <HiOutlineCurrencyRupee className="ds-icon-lg text-slate-400 flex-shrink-0" />
                    <div className="space-y-1.5">
                        <p className="ds-body text-slate-700">
                            Creating, editing and approving templates is <span className="font-bold">free</span>, however
                            many you add. Meta charges <span className="font-bold">per message delivered</span>, at a rate
                            that depends on the template&apos;s category and the recipient&apos;s country.
                        </p>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                            <span className="flex items-center gap-1.5">
                                <Badge variant="danger" className="text-[9px] font-black uppercase">Expensive</Badge>
                                <span className="ds-caption text-slate-500">Marketing — campaigns, birthday wishes</span>
                            </span>
                            <span className="flex items-center gap-1.5">
                                <Badge variant="success" className="text-[9px] font-black uppercase">Lower cost</Badge>
                                <span className="ds-caption text-slate-500">Utility — order, wallet, plan updates</span>
                            </span>
                            <span className="flex items-center gap-1.5">
                                <Badge variant="gray" className="text-[9px] font-black uppercase">Free</Badge>
                                <span className="ds-caption text-slate-500">Replies within 24h of a customer message</span>
                            </span>
                        </div>
                        <p className="ds-caption text-slate-400">
                            Cost scales with how many people you send to, not how many templates exist. A campaign to
                            every customer is the most expensive action in this panel. See WhatsApp Manager &rsaquo;
                            Billing for your live rate card.
                        </p>
                    </div>
                </div>
            </Card>

            {loadError && (
                <Card className="ds-card-compact bg-rose-50 border-rose-100">
                    <div className="flex gap-3 items-start justify-between">
                        <div className="flex gap-3 items-start">
                            <HiOutlineExclamationTriangle className="ds-icon-lg text-rose-600 flex-shrink-0" />
                            <p className="ds-body text-rose-800">{loadError}</p>
                        </div>
                        <button
                            type="button"
                            onClick={fetchAll}
                            className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-rose-700 hover:text-rose-900 shrink-0"
                        >
                            <HiOutlineArrowPath className="h-3.5 w-3.5" />
                            Retry
                        </button>
                    </div>
                </Card>
            )}

            {isLoading && templates.length === 0 && (
                <Card className="ds-card-standard">
                    <div className="text-center py-12">
                        <div className="h-16 w-16 bg-slate-50 rounded-xl flex items-center justify-center mx-auto mb-4">
                            <HiOutlineChatBubbleLeftRight className="h-8 w-8 text-slate-200" />
                        </div>
                        <p className="ds-caption text-slate-400">Loading templates...</p>
                    </div>
                </Card>
            )}

            {!isLoading && !loadError && templates.length === 0 && (
                <Card className="ds-card-standard">
                    <div className="text-center py-12">
                        <p className="ds-caption text-slate-400">No templates found.</p>
                    </div>
                </Card>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {templates.map((template) => (
                    <TemplateCard
                        key={template.messageType}
                        template={template}
                        onSave={handleSave}
                        onReset={handleReset}
                        onSubmit={handleSubmit}
                        savingType={savingType}
                    />
                ))}
            </div>
        </div>
    );
};

export default WhatsAppTemplates;
