import { Navigate, Route, Routes } from "react-router";
import { Layout } from "./components/Layout";
import { Loading } from "./components/ui";
import { AuditLogPage } from "./pages/AuditLog";
import { ExpensesPage } from "./pages/Expenses";
import { HomePage } from "./pages/Home";
import { JoinPage } from "./pages/Join";
import { MatchDayPage } from "./pages/MatchDay";
import { MatchesPage } from "./pages/Matches";
import { MembersPage } from "./pages/Members";
import { MorePage } from "./pages/More";
import { PeoplePage } from "./pages/People";
import { SettingsPage } from "./pages/Settings";
import { SignInPage } from "./pages/SignIn";
import { SlotsPage } from "./pages/Slots";
import { GuidePage } from "./pages/Guide";
import { useSession } from "./session";

export function App() {
  const { loading, user, isAdmin, isOwner } = useSession();
  if (loading) return <Loading />;
  if (!user) return <SignInPage />;
  if (user.status !== "active") return <JoinPage />;
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/matches" element={<MatchesPage />} />
        <Route path="/matches/:id" element={<MatchDayPage />} />
        <Route path="/people" element={<PeoplePage />} />
        <Route path="/slots" element={<SlotsPage />} />
        <Route path="/guide" element={<GuidePage />} />
        <Route path="/expenses" element={<ExpensesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/more" element={<MorePage />} />
        {isAdmin && <Route path="/audit" element={<AuditLogPage />} />}
        {isOwner && <Route path="/members" element={<MembersPage />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
