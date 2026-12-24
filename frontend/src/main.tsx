import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, Route, Routes } from "react-router-dom";
import "./index.css";
import Storefront from "./pages/Storefront";
import { Router } from "./runtime";
import ChatWidget from "./widget/ChatWidget";

// The workspace loads on demand, keeping the widget small.
const Shell = lazy(() => import("./workspace/Shell"));
const Overview = lazy(() => import("./workspace/Overview"));
const Inbox = lazy(() => import("./workspace/Inbox"));
const Knowledge = lazy(() => import("./workspace/Knowledge"));
const Incidents = lazy(() => import("./workspace/Incidents"));
const Reports = lazy(() => import("./workspace/Reports"));
const Settings = lazy(() => import("./workspace/Settings"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<Storefront />} />
          {/* Loaded inside an iframe by public/embed.js on any website. */}
          <Route path="/widget" element={<ChatWidget mode="embedded" />} />
          <Route path="/dashboard" element={<Shell />}>
            <Route index element={<Navigate to="overview" replace />} />
            <Route path="overview" element={<Overview />} />
            <Route path="inbox" element={<Inbox />} />
            <Route path="inbox/:ticketId" element={<Inbox />} />
            <Route path="conversations" element={<Navigate to="../inbox" replace />} />
            <Route path="conversations/:conversationId" element={<Inbox />} />
            <Route path="knowledge" element={<Knowledge />} />
            <Route path="knowledge/:view" element={<Knowledge />} />
            <Route path="incidents" element={<Incidents />} />
            <Route path="reports" element={<Reports />} />
            <Route path="reports/:tab" element={<Reports />} />
            <Route path="settings" element={<Settings />} />
            <Route path="settings/:tab" element={<Settings />} />
            {/* Addresses from the first release. */}
            <Route path="knowledge-base" element={<Navigate to="../knowledge" replace />} />
            <Route path="model-quality" element={<Navigate to="../reports/answers" replace />} />
            <Route path="*" element={<Navigate to="/dashboard/overview" replace />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Router>
  </StrictMode>,
);
