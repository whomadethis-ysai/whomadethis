import Dashboard from "../components/Dashboard";

/** The only route. Views are picked by the URL hash (#target?query), see lib/route.ts. */
export default function Page() {
  return <Dashboard />;
}
