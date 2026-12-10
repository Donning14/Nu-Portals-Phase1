import { Page } from "../components/Shell";
import { DiscoveryWorkspace } from "../components/DiscoveryWorkspace";

export default function AiSimulation() {
  return (
    <Page title="AI Simulation">
      <DiscoveryWorkspace mode="guest" />
    </Page>
  );
}
