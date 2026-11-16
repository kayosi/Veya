import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ModeInfo } from "@/lib/voice-client";
import { ModeControls } from "./ModeControls";

const mode: ModeInfo = {
  id: "harmonized",
  label: "Harmonized",
  description: "d",
  processed: true,
  params: [
    { name: "intensity", label: "Intensity", kind: "slider", default: 0.5, min: 0, max: 1 },
    {
      name: "feel",
      label: "Feel",
      kind: "choice",
      default: "bright",
      choices: [
        { value: "bright", label: "Bright" },
        { value: "warm", label: "Warm" },
      ],
    },
    { name: "pad", label: "Add a soft pad", kind: "toggle", default: true },
  ],
};

describe("ModeControls (generated from the engine's own metadata)", () => {
  it("renders a slider, a choice and a toggle with friendly labels", () => {
    render(<ModeControls mode={mode} values={{}} onChange={() => undefined} />);
    expect(screen.getByLabelText("How musical?")).toHaveAttribute("type", "range");
    expect(screen.getByRole("radio", { name: "Bright" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Add a soft pad" })).toBeChecked();
  });

  it("reports changes", async () => {
    const onChange = vi.fn();
    render(<ModeControls mode={mode} values={{}} onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Warm" }));
    expect(onChange).toHaveBeenCalledWith("feel", "warm");
    await userEvent.click(screen.getByRole("checkbox", { name: "Add a soft pad" }));
    expect(onChange).toHaveBeenCalledWith("pad", false);
  });

  it("renders nothing for a style with no settings (Natural)", () => {
    const { container } = render(
      <ModeControls mode={{ ...mode, params: [] }} values={{}} onChange={() => undefined} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
