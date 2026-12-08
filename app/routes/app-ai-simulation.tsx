import { Protected } from "../components/Protected";
import { DiscoveryWorkspace } from "../components/DiscoveryWorkspace";

export default function AppAiSimulation() {
  return (
    <Protected title="Organization discovery">
      <DiscoveryWorkspace mode="tenant" />
    </Protected>
  );
}
