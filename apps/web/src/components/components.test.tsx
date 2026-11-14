import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { avatarColorIndex, initialsOf } from "./Avatar";
import { Button } from "./Button";
import { Chip } from "./Chip";
import { StatePanel } from "./StatePanel";
import { TextField } from "./TextField";
import { formatDuration, Waveform, waveformHeights } from "./Waveform";

describe("Button", () => {
  it("fires onClick", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Say hello</Button>);
    await userEvent.click(screen.getByRole("button", { name: "Say hello" }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("blocks repeat activation and announces busy while loading", async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Sending
      </Button>,
    );
    const btn = screen.getByRole("button", { name: "Sending" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("aria-busy", "true");
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("defaults to type=button so it never submits a form by accident", () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole("button")).toHaveAttribute("type", "button");
  });
});

describe("Avatar helpers", () => {
  it("builds initials from Latin and non-Latin names", () => {
    expect(initialsOf("Amara Okafor")).toBe("AO");
    expect(initialsOf("小林 結衣")).toBe("小結");
    expect(initialsOf("madonna")).toBe("M");
    expect(initialsOf("   ")).toBe("?");
  });
  it("assigns a stable colour bucket", () => {
    expect(avatarColorIndex("Amara Okafor")).toBe(avatarColorIndex("Amara Okafor"));
    expect(avatarColorIndex("x")).toBeGreaterThanOrEqual(0);
    expect(avatarColorIndex("x")).toBeLessThan(4);
  });
});

describe("TextField", () => {
  it("associates label, hint and error for assistive tech", () => {
    render(<TextField label="Handle" hint="Pick a unique name" error="Already taken" />);
    const input = screen.getByLabelText("Handle");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const described = input.getAttribute("aria-describedby") ?? "";
    expect(described.split(" ")).toHaveLength(2);
    expect(document.getElementById(described.split(" ")[1] ?? "")).toHaveTextContent(
      "Already taken",
    );
  });
  it("is valid and undescribed without hint or error", () => {
    render(<TextField label="Name" />);
    const input = screen.getByLabelText("Name");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");
  });
});

describe("Chip", () => {
  it("acts as a toggle with aria-pressed when interactive", async () => {
    const onToggle = vi.fn();
    render(
      <Chip selected onToggle={onToggle}>
        Football
      </Chip>,
    );
    const chip = screen.getByRole("button", { name: "Football" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(chip);
    expect(onToggle).toHaveBeenCalledOnce();
  });
});

describe("StatePanel", () => {
  it("announces errors assertively and others politely", () => {
    const { rerender } = render(<StatePanel kind="error" title="Oops" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Oops");
    rerender(<StatePanel kind="empty" title="Nothing yet" />);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing yet");
  });
  it("marks loading as busy and renders an action", () => {
    render(
      <StatePanel kind="loading" title="Loading" action={<button type="button">Cancel</button>} />,
    );
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });
});

describe("Waveform", () => {
  it("is deterministic per seed and bounded", () => {
    const a = waveformHeights("seed", 40);
    expect(a).toEqual(waveformHeights("seed", 40));
    expect(a).not.toEqual(waveformHeights("other", 40));
    for (const h of a) {
      expect(h).toBeGreaterThanOrEqual(0.15);
      expect(h).toBeLessThanOrEqual(1);
    }
  });
  it("formats durations", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(125)).toBe("2:05");
    expect(formatDuration(-3)).toBe("0:00");
  });
  it("has an accessible label distinguishing musical from natural voice", () => {
    const { rerender } = render(<Waveform kind="natural" seed="a" durationSeconds={18} />);
    expect(screen.getByRole("img", { name: "Voice message, 0:18" })).toBeInTheDocument();
    rerender(<Waveform kind="musical" seed="a" durationSeconds={24} />);
    expect(screen.getByRole("img", { name: "Musical voice message, 0:24" })).toBeInTheDocument();
  });
  it("draws the melodic contour only for musical voice", () => {
    const { container, rerender } = render(<Waveform kind="natural" seed="a" />);
    expect(container.querySelector("path")).toBeNull();
    rerender(<Waveform kind="musical" seed="a" />);
    expect(container.querySelector("path")).not.toBeNull();
  });
});
