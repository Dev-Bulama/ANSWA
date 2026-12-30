import { Suspense, useEffect, useState } from 'react';
import { lazyRetry as lazy } from '@/lib/lazyRetry';
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useBootstrap, useMe } from '@/hooks/useSession';
import { useBrandColors } from '@/hooks/useTheme';
import { WorkspaceContext } from '@/hooks/useWorkspace';
import { takeAfterAuth } from '@/lib/afterAuth';
import { WORKSPACE_NAV } from '@/lib/nav';
import { AppShell } from '@/components/layout/AppShell';
import { Skeleton } from '@/components/ui/misc';
import Login from '@/pages/auth/Login';
import Register from '@/pages/auth/Register';
import {
  AcceptInvite,
  ConfirmEmailChange,
  ForgotPassword,
  ResetPassword,
  VerifyEmail,
} from '@/pages/auth/Recovery';
import Home from '@/pages/app/Home';
import Planned from '@/pages/app/Planned';
import NewWorkspace from '@/pages/app/NewWorkspace';
import SettingsLayout from '@/pages/app/settings/SettingsLayout';
import WorkspaceSettings from '@/pages/app/settings/WorkspaceSettings';
import Team from '@/pages/app/settings/Team';
import Profile from '@/pages/app/settings/Profile';
import Security, { TwoFactorCard } from '@/pages/app/settings/Security';
const AiSettings = lazy(() => import('@/pages/app/settings/AiSettings'));
const Marketer = lazy(() => import('@/pages/app/Marketer'));
const AdminMarketers = lazy(() => import('@/pages/admin/Marketers'));
const Channels = lazy(() => import('@/pages/app/channels/Channels'));
const WidgetEditor = lazy(() => import('@/pages/app/channels/WidgetEditor'));
const ChannelDetail = lazy(() => import('@/pages/app/channels/ChannelDetail'));
const Dialog360Callback = lazy(() => import('@/pages/app/channels/Dialog360Callback'));
const TestSignup = lazy(() => import('@/pages/app/channels/TestSignup'));
const ChatForms = lazy(() => import('@/pages/app/channels/Forms'));
const Orders = lazy(() => import('@/pages/app/commerce/Orders'));
const OrderDetail = lazy(() => import('@/pages/app/commerce/OrderDetail'));
const Products = lazy(() => import('@/pages/app/commerce/Products'));
const ProductEditor = lazy(() => import('@/pages/app/commerce/ProductEditor'));
const Coupons = lazy(() => import('@/pages/app/commerce/Coupons'));
const Documents = lazy(() => import('@/pages/app/commerce/Documents'));
const Sites = lazy(() => import('@/pages/app/sites/Sites'));
const Automations = lazy(() => import('@/pages/app/automations/Automations'));
const SiteEditor = lazy(() => import('@/pages/app/sites/SiteEditor'));
const DocumentDetail = lazy(() => import('@/pages/app/commerce/DocumentDetail'));
const Transfers = lazy(() => import('@/pages/app/commerce/Transfers'));
const Kitchen = lazy(() => import('@/pages/app/commerce/Kitchen'));
const CommerceSettings = lazy(() => import('@/pages/app/commerce/CommerceSettings'));
const PaymentSettings = lazy(() => import('@/pages/app/settings/PaymentSettings'));
const Bookings = lazy(() => import('@/pages/app/bookings/Bookings'));
const BookingDetail = lazy(() => import('@/pages/app/bookings/BookingDetail'));
const BookingServices = lazy(() => import('@/pages/app/bookings/Services'));
const BookingTeam = lazy(() => import('@/pages/app/bookings/Team'));
const BookingSettings = lazy(() => import('@/pages/app/bookings/BookingSettings'));
const Campaigns = lazy(() => import('@/pages/app/campaigns/Campaigns'));
const CampaignEditor = lazy(() => import('@/pages/app/campaigns/CampaignEditor'));
const CampaignDetail = lazy(() => import('@/pages/app/campaigns/CampaignDetail'));
const Drips = lazy(() => import('@/pages/app/campaigns/Drips'));
const BulkSms = lazy(() => import('@/pages/app/campaigns/BulkSms'));
const SmsAgent = lazy(() => import('@/pages/app/campaigns/SmsAgent'));
const BulkEmail = lazy(() => import('@/pages/app/campaigns/BulkEmail'));
const WhatsappAds = lazy(() => import('@/pages/app/campaigns/WhatsappAds'));
const Reviews = lazy(() => import('@/pages/app/reviews/Reviews'));
const ReviewRequests = lazy(() => import('@/pages/app/reviews/ReviewRequests'));
const ReviewSettings = lazy(() => import('@/pages/app/reviews/ReviewSettings'));
const ProductReviews = lazy(() => import('@/pages/app/reviews/ProductReviews'));
const Email = lazy(() => import('@/pages/app/email/Email'));
const EmailSetup = lazy(() => import('@/pages/app/email/Setup'));
const EmailDomains = lazy(() =>
  import('@/pages/app/email/Setup').then((m) => ({ default: m.Domains })),
);
const EmailNewDomain = lazy(() =>
  import('@/pages/app/email/Setup').then((m) => ({ default: m.NewDomain })),
);
const EmailSettings = lazy(() => import('@/pages/app/email/Settings'));
const Toolkit = lazy(() => import('@/pages/app/toolkit/Toolkit'));
const ToolkitSite = lazy(() => import('@/pages/app/toolkit/SiteDetail'));
const ToolkitMonitors = lazy(() => import('@/pages/app/toolkit/Monitors'));
const ToolkitMonitor = lazy(() => import('@/pages/app/toolkit/MonitorDetail'));
const ToolkitIncidents = lazy(() => import('@/pages/app/toolkit/Incidents'));
const ToolkitStatusPages = lazy(() => import('@/pages/app/toolkit/StatusPages'));
const ToolkitVisibility = lazy(() => import('@/pages/app/toolkit/Visibility'));
const Studio = lazy(() => import('@/pages/app/content/Studio'));
const CopyStudio = lazy(() => import('@/pages/app/content/Copy'));
const ContentCalendar = lazy(() => import('@/pages/app/content/Calendar'));
const Gallery = lazy(() => import('@/pages/app/content/Gallery'));
const BrandKit = lazy(() => import('@/pages/app/content/BrandKit'));
const BioBuilder = lazy(() => import('@/pages/app/content/Bio'));
const SocialPosts = lazy(() => import('@/pages/app/content/Social'));
const Billing = lazy(() => import('@/pages/app/billing/Billing'));
const BillingPlans = lazy(() => import('@/pages/app/billing/Plans'));
const Referrals = lazy(() => import('@/pages/app/billing/Referrals'));
const AgencyPage = lazy(() => import('@/pages/app/billing/Agency'));
const Calls = lazy(() => import('@/pages/app/receptionist/Calls'));
const CallDetail = lazy(() => import('@/pages/app/receptionist/CallDetail'));
const TestCall = lazy(() => import('@/pages/app/receptionist/TestCall'));
const Numbers = lazy(() => import('@/pages/app/receptionist/Numbers'));
const Leads = lazy(() => import('@/pages/app/receptionist/Leads'));
const Insights = lazy(() => import('@/pages/app/receptionist/Insights'));
const ReceptionistSettings = lazy(() => import('@/pages/app/receptionist/ReceptionistSettings'));

const Onboarding = lazy(() => import('@/pages/app/onboarding/Onboarding'));
const Inbox = lazy(() => import('@/pages/app/inbox/Inbox'));
const Contacts = lazy(() => import('@/pages/app/crm/Contacts'));
const ContactDetail = lazy(() => import('@/pages/app/crm/ContactDetail'));
const Duplicates = lazy(() => import('@/pages/app/crm/Duplicates'));
const Pipeline = lazy(() => import('@/pages/app/crm/Pipeline'));
const Tasks = lazy(() => import('@/pages/app/crm/Tasks'));
const Integrations = lazy(() => import('@/pages/app/integrations/Integrations'));
const Analytics = lazy(() => import('@/pages/app/analytics/Analytics'));
const Help = lazy(() => import('@/pages/app/help/Help'));
const TicketDetail = lazy(() =>
  import('@/pages/app/help/Help').then((m) => ({ default: m.TicketDetail })),
);
const Domains = lazy(() => import('@/pages/app/domains/Domains'));
const InboxSettings = lazy(() => import('@/pages/app/settings/InboxSettings'));
const CrmSettings = lazy(() => import('@/pages/app/settings/CrmSettings'));
const NotificationSettings = lazy(() => import('@/pages/app/settings/NotificationSettings'));
import BotsList from '@/pages/app/bots/BotsList';
import BotLayout from '@/pages/app/bots/BotLayout';
import Knowledge from '@/pages/app/bots/Knowledge';
import Qa from '@/pages/app/bots/Qa';
import Playground from '@/pages/app/bots/Playground';
import Unanswered from '@/pages/app/bots/Unanswered';
import BotActions from '@/pages/app/bots/Actions';
import BotSettings from '@/pages/app/bots/BotSettings';

// The admin panel is only for staff: load it on demand.
const AdminShell = lazy(() =>
  import('@/components/layout/AdminShell').then((m) => ({ default: m.AdminShell })),
);
const AdminDashboard = lazy(() => import('@/pages/admin/Dashboard'));
const AdminBilling = lazy(() => import('@/pages/admin/Billing'));
const AdminUsers = lazy(() => import('@/pages/admin/Users'));
const AdminWorkspaces = lazy(() => import('@/pages/admin/Workspaces'));
const AdminSettings = lazy(() => import('@/pages/admin/Settings'));
const AdminAi = lazy(() => import('@/pages/admin/Ai'));
const AdminMessaging = lazy(() => import('@/pages/admin/Messaging'));
const AdminVoice = lazy(() => import('@/pages/admin/Voice'));
const AdminBusinessEmail = lazy(() => import('@/pages/admin/BusinessEmail'));
const AdminGrowth = lazy(() => import('@/pages/admin/Growth'));
const AdminReviewLeads = lazy(() => import('@/pages/admin/ReviewLeads'));
const AdminDomains = lazy(() => import('@/pages/admin/Domains'));
const Growth = lazy(() => import('@/pages/app/growth/Growth'));
const lazyMisc = (name) =>
  lazy(() => import('@/pages/admin/Misc').then((m) => ({ default: m[name] })));
const AdminPlans = lazyMisc('AdminPlans');
const AdminFlags = lazyMisc('AdminFlags');
const AdminEmailTemplates = lazyMisc('AdminEmailTemplates');
const AdminJobs = lazyMisc('AdminJobs');
const AdminLogs = lazyMisc('AdminLogs');
const AdminMessages = lazyMisc('AdminMessages');
const AdminSupport = lazy(() => import('@/pages/admin/Support'));
const AdminSystem = lazyMisc('AdminSystem');

function FullPageLoader() {
  return (
    <div className="flex min-h-dvh" aria-busy="true" aria-label="Loading">
      <div className="hidden w-64 border-r border-border bg-sidebar p-4 lg:block">
        <Skeleton className="mb-6 h-8 w-32" />
        {Array.from({ length: 10 }, (_, i) => (
          <Skeleton key={i} className="mb-2 h-8" />
        ))}
      </div>
      <div className="flex-1 p-8">
        <Skeleton className="mb-4 h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    </div>
  );
}

function RequireAuth() {
  const { data, isLoading } = useMe();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  useEffect(() => {
    const onExpired = () => {
      qc.setQueryData(['me'], (old) => ({ ...(old ?? {}), user: null }));
      navigate(`/app/login?next=${encodeURIComponent(location.pathname)}`);
    };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, [navigate, location.pathname, qc]);
  if (isLoading) return <FullPageLoader />;
  if (!data?.user)
    return (
      <Navigate
        to={`/app/login?next=${encodeURIComponent(location.pathname + location.search)}`}
        replace
      />
    );
  return <Outlet />;
}

function GuestOnly() {
  const { data, isLoading } = useMe();
  if (isLoading) return <FullPageLoader />;
  if (data?.user) return <Navigate to={takeAfterAuth() ?? '/app'} replace />;
  return <Outlet />;
}

function AppIndex() {
  const { data } = useMe();
  const first = data.workspaces?.[0];
  // Home-screen shortcuts (PWA manifest) open /app?go=inbox etc.
  const go = new URLSearchParams(window.location.search).get('go');
  if (first)
    return (
      <Navigate
        to={`/app/w/${first.id}${go && ['inbox', 'contacts'].includes(go) ? `/${go}` : ''}`}
        replace
      />
    );
  if (data.user.platformRole) return <Navigate to="/app/admin" replace />;
  if (data.marketer) return <Navigate to="/app/marketer" replace />;
  return <Navigate to="/app/new-workspace" replace />;
}

function WorkspaceRoute() {
  const { wsId } = useParams();
  const { data } = useMe();
  const workspace = data.workspaces.find((w) => w.id === wsId);
  if (!workspace) return <Navigate to="/app" replace />;
  return (
    <WorkspaceContext.Provider value={{ workspace }}>
      <AppShell />
    </WorkspaceContext.Provider>
  );
}

function AdminRoute() {
  const { data } = useMe();
  // Stays open until the recovery codes are closed, even after `me` refreshes.
  const [gate, setGate] = useState(() => !data.user.twoFactorEnabled);
  if (!data.user.platformRole) return <Navigate to="/app" replace />;
  if (data.impersonator) return <Navigate to="/app" replace />;
  if (gate || !data.user.twoFactorEnabled) {
    return (
      <div className="grid min-h-dvh place-items-center p-4 sm:p-6">
        <div className="w-full max-w-xl min-w-0 space-y-6">
          <div className="text-center">
            <ShieldAlert className="mx-auto size-10 text-warning" aria-hidden />
            <h1 className="mt-4 text-xl font-semibold">Turn on two-factor authentication</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Platform staff must use two-factor authentication before opening the admin panel.
            </p>
          </div>
          <TwoFactorCard onDone={() => setGate(false)} />
        </div>
      </div>
    );
  }
  return (
    <Suspense fallback={<FullPageLoader />}>
      <AdminShell />
    </Suspense>
  );
}

const lazyPage = (el) => (
  <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>{el}</Suspense>
);

export default function App() {
  const { data: boot } = useBootstrap();
  useBrandColors(boot?.branding);
  useEffect(() => {
    if (boot?.branding?.name) document.title = boot.branding.name;
  }, [boot?.branding?.name]);

  return (
    <Routes>
      <Route path="/app" element={<GuestOnly />}>
        <Route path="login" element={<Login />} />
        <Route path="register" element={<Register />} />
        <Route path="forgot-password" element={<ForgotPassword />} />
        <Route path="reset-password" element={<ResetPassword />} />
      </Route>
      <Route path="/app/verify-email" element={<VerifyEmail />} />
      <Route path="/app/confirm-email" element={<ConfirmEmailChange />} />
      <Route path="/app/invite" element={<AcceptInvite />} />
      <Route path="/app" element={<RequireAuth />}>
        <Route index element={<AppIndex />} />
        <Route path="new-workspace" element={<NewWorkspace />} />
        <Route path="marketer" element={lazyPage(<Marketer />)} />
        <Route path="connect/360dialog" element={lazyPage(<Dialog360Callback />)} />
        <Route path="w/:wsId" element={<WorkspaceRoute />}>
          <Route index element={<Home />} />
          <Route path="settings" element={<SettingsLayout />}>
            <Route index element={<Navigate to="workspace" replace />} />
            <Route path="workspace" element={<WorkspaceSettings />} />
            <Route path="team" element={<Team />} />
            <Route path="profile" element={<Profile />} />
            <Route path="security" element={<Security />} />
            <Route path="ai" element={lazyPage(<AiSettings />)} />
            <Route path="inbox" element={lazyPage(<InboxSettings />)} />
            <Route path="crm" element={lazyPage(<CrmSettings />)} />
            <Route path="notifications" element={lazyPage(<NotificationSettings />)} />
            <Route path="payments" element={lazyPage(<PaymentSettings />)} />
          </Route>
          <Route path="bots" element={<BotsList />} />
          <Route path="bots/:botId" element={<BotLayout />}>
            <Route index element={<Knowledge />} />
            <Route path="qa" element={<Qa />} />
            <Route path="playground" element={<Playground />} />
            <Route path="unanswered" element={<Unanswered />} />
            <Route path="actions" element={<BotActions />} />
            <Route path="settings" element={<BotSettings />} />
          </Route>
          <Route path="channels" element={lazyPage(<Channels />)} />
          <Route path="inbox/:conversationId?" element={lazyPage(<Inbox />)} />
          <Route path="contacts" element={lazyPage(<Contacts />)} />
          <Route path="contacts/duplicates" element={lazyPage(<Duplicates />)} />
          <Route path="contacts/:contactId" element={lazyPage(<ContactDetail />)} />
          <Route path="pipeline" element={lazyPage(<Pipeline />)} />
          <Route path="tasks" element={lazyPage(<Tasks />)} />
          <Route path="integrations" element={lazyPage(<Integrations />)} />
          <Route path="analytics" element={lazyPage(<Analytics />)} />
          <Route path="help" element={lazyPage(<Help />)} />
          <Route path="help/tickets/:ticketId" element={lazyPage(<TicketDetail />)} />
          <Route path="domains" element={lazyPage(<Domains />)} />
          <Route path="channels/web/:botId" element={lazyPage(<WidgetEditor />)} />
          <Route path="channels/m/:channelId" element={lazyPage(<ChannelDetail />)} />
          <Route path="channels/forms" element={lazyPage(<ChatForms />)} />
          <Route path="channels/whatsapp-signup/:channelId" element={lazyPage(<TestSignup />)} />
          <Route path="orders" element={lazyPage(<Orders />)} />
          <Route path="orders/products" element={lazyPage(<Products />)} />
          <Route path="orders/products/:productId" element={lazyPage(<ProductEditor />)} />
          <Route path="orders/coupons" element={lazyPage(<Coupons />)} />
          <Route path="orders/documents" element={lazyPage(<Documents />)} />
          <Route path="orders/documents/:docId" element={lazyPage(<DocumentDetail />)} />
          <Route path="orders/transfers" element={lazyPage(<Transfers />)} />
          <Route path="orders/kitchen" element={lazyPage(<Kitchen />)} />
          <Route path="orders/settings" element={lazyPage(<CommerceSettings />)} />
          <Route path="orders/:orderId" element={lazyPage(<OrderDetail />)} />
          <Route path="bookings" element={lazyPage(<Bookings />)} />
          <Route path="bookings/services" element={lazyPage(<BookingServices />)} />
          <Route path="bookings/team" element={lazyPage(<BookingTeam />)} />
          <Route path="bookings/settings" element={lazyPage(<BookingSettings />)} />
          <Route path="bookings/:bookingId" element={lazyPage(<BookingDetail />)} />
          <Route path="receptionist" element={lazyPage(<Calls />)} />
          <Route path="receptionist/calls/:callId" element={lazyPage(<CallDetail />)} />
          <Route path="receptionist/test" element={lazyPage(<TestCall />)} />
          <Route path="receptionist/numbers" element={lazyPage(<Numbers />)} />
          <Route path="receptionist/leads" element={lazyPage(<Leads />)} />
          <Route path="receptionist/insights" element={lazyPage(<Insights />)} />
          <Route path="receptionist/settings" element={lazyPage(<ReceptionistSettings />)} />
          <Route path="campaigns" element={lazyPage(<Campaigns />)} />
          <Route path="campaigns/new" element={lazyPage(<CampaignEditor />)} />
          <Route path="campaigns/drips" element={lazyPage(<Drips />)} />
          <Route path="campaigns/bulk-sms" element={lazyPage(<BulkSms />)} />
          <Route path="campaigns/sms-agent" element={lazyPage(<SmsAgent />)} />
          <Route path="campaigns/bulk-email" element={lazyPage(<BulkEmail />)} />
          <Route path="campaigns/whatsapp-ads" element={lazyPage(<WhatsappAds />)} />
          <Route path="campaigns/sms-agent/:blastId" element={lazyPage(<SmsAgent />)} />
          <Route path="campaigns/:campaignId/edit" element={lazyPage(<CampaignEditor />)} />
          <Route path="campaigns/:campaignId" element={lazyPage(<CampaignDetail />)} />
          <Route path="reviews" element={lazyPage(<Reviews />)} />
          <Route path="reviews/products" element={lazyPage(<ProductReviews />)} />
          <Route path="reviews/requests" element={lazyPage(<ReviewRequests />)} />
          <Route path="reviews/settings" element={lazyPage(<ReviewSettings />)} />
          <Route path="growth" element={lazyPage(<Growth />)} />
          <Route path="email" element={lazyPage(<Email />)} />
          <Route path="email/t/:threadId" element={lazyPage(<Email />)} />
          <Route path="email/domains" element={lazyPage(<EmailDomains />)} />
          <Route path="email/domains/new" element={lazyPage(<EmailNewDomain />)} />
          <Route path="email/domains/:domainId" element={lazyPage(<EmailSetup />)} />
          <Route path="email/settings" element={lazyPage(<EmailSettings />)} />
          <Route path="toolkit" element={lazyPage(<Toolkit />)} />
          <Route path="toolkit/visibility" element={lazyPage(<ToolkitVisibility />)} />
          <Route path="toolkit/sites/:siteId/:tab?" element={lazyPage(<ToolkitSite />)} />
          <Route path="toolkit/monitors" element={lazyPage(<ToolkitMonitors />)} />
          <Route path="toolkit/monitors/:monitorId" element={lazyPage(<ToolkitMonitor />)} />
          <Route path="toolkit/incidents" element={lazyPage(<ToolkitIncidents />)} />
          <Route path="toolkit/status-pages" element={lazyPage(<ToolkitStatusPages />)} />
          <Route path="automations" element={lazyPage(<Automations />)} />
          <Route path="sites" element={lazyPage(<Sites />)} />
          <Route path="sites/:sitePageId" element={lazyPage(<SiteEditor />)} />
          <Route path="content" element={lazyPage(<Studio />)} />
          <Route path="content/copy" element={lazyPage(<CopyStudio />)} />
          <Route path="content/calendar" element={lazyPage(<ContentCalendar />)} />
          <Route path="content/gallery" element={lazyPage(<Gallery />)} />
          <Route path="content/brand" element={lazyPage(<BrandKit />)} />
          <Route path="content/bio" element={lazyPage(<BioBuilder />)} />
          <Route path="content/social" element={lazyPage(<SocialPosts />)} />
          <Route path="billing" element={lazyPage(<Billing />)} />
          <Route path="billing/plans" element={lazyPage(<BillingPlans />)} />
          <Route path="billing/referrals" element={lazyPage(<Referrals />)} />
          <Route path="billing/agency" element={lazyPage(<AgencyPage />)} />
          <Route path="onboarding" element={lazyPage(<Onboarding />)} />
          {WORKSPACE_NAV.filter((n) => n.phase).map((n) => (
            <Route key={n.key} path={`${n.path}/*`} element={<Planned item={n} />} />
          ))}
        </Route>
        <Route path="admin" element={<AdminRoute />}>
          <Route index element={lazyPage(<AdminDashboard />)} />
          <Route path="users/:id?" element={lazyPage(<AdminUsers />)} />
          <Route path="workspaces/:id?" element={lazyPage(<AdminWorkspaces />)} />
          <Route path="plans" element={lazyPage(<AdminPlans />)} />
          <Route path="billing" element={lazyPage(<AdminBilling />)} />
          <Route path="settings" element={lazyPage(<AdminSettings />)} />
          <Route path="ai" element={lazyPage(<AdminAi />)} />
          <Route path="messaging" element={lazyPage(<AdminMessaging />)} />
          <Route path="voice" element={lazyPage(<AdminVoice />)} />
          <Route path="email" element={lazyPage(<AdminBusinessEmail />)} />
          <Route path="growth" element={lazyPage(<AdminGrowth />)} />
          <Route path="review-leads" element={lazyPage(<AdminReviewLeads />)} />
          <Route path="marketers" element={lazyPage(<AdminMarketers />)} />
          <Route path="domains" element={lazyPage(<AdminDomains />)} />
          <Route path="flags" element={lazyPage(<AdminFlags />)} />
          <Route path="email-templates" element={lazyPage(<AdminEmailTemplates />)} />
          <Route path="jobs" element={lazyPage(<AdminJobs />)} />
          <Route path="logs" element={lazyPage(<AdminLogs />)} />
          <Route path="messages" element={lazyPage(<AdminMessages />)} />
          <Route path="system" element={lazyPage(<AdminSystem />)} />
          <Route path="support" element={lazyPage(<AdminSupport />)} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/app" replace />} />
    </Routes>
  );
}
