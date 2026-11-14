import { ButtonLink } from "@/components/Button";
import { StatePanel } from "@/components/StatePanel";

export default function NotFound() {
  return (
    <StatePanel
      kind="empty"
      title="We couldn't find that page"
      description="The link may be old, or the page hasn't been built yet."
      action={<ButtonLink href="/">Back to home</ButtonLink>}
    />
  );
}
