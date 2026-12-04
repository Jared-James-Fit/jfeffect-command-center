import { cloneElement, Fragment, isValidElement, type ComponentType, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface OverlayHeaderProps extends HTMLAttributes<HTMLDivElement> {
  navigation?: ReactNode;
  navigationInset?: string;
  navigationAbove?: boolean;
}

export function OverlayHeader({ children, className, navigation, navigationInset, navigationAbove, style, ...props }: OverlayHeaderProps) {
  return (
    <div
      {...props}
      className={cn(
        "flex flex-col justify-center text-left",
        className,
        navigation && (navigationAbove
          ? "min-w-0 gap-1 space-y-0"
          : "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 space-y-0 [&>*]:col-start-2"),
      )}
      style={navigationInset ? { ...style, marginBlockStart: navigationInset } : style}
    >
      {navigation && <div className={navigationAbove ? "self-start" : "row-span-2 row-start-1 self-start [&&]:col-start-1"}>{navigation}</div>}
      <Fragment>{children}</Fragment>
    </div>
  );
}

/** Put the default action in the first visible header, including headers inside
 * layout wrappers. Feature components and nested overlays own their own contents. */
export function withOverlayNavigation(
  children: ReactNode,
  Header: ComponentType<OverlayHeaderProps>,
  navigation: ReactNode,
  navigationInset?: string,
): ReactNode {
  let placed = false;

  function visit(node: ReactNode): ReactNode {
    if (placed) return node;
    if (Array.isArray(node)) return node.map(visit);
    if (!isValidElement<OverlayHeaderProps>(node)) return node;
    const { props, type } = node;
    if (props.hidden || props["aria-hidden"] === true || props["aria-hidden"] === "true" || /(?:^|\s)(?:sr-only|hidden)(?:\s|$)/.test(props.className ?? "")) return node;
    if (type === Header) {
      placed = true;
      return cloneElement(node, {
        navigation: props.navigation ?? navigation,
        navigationInset: props.navigationInset ?? navigationInset,
      });
    }
    if (type !== Fragment && typeof type !== "string") return node;
    const nested = visit(props.children);
    return placed ? cloneElement(node, undefined, nested) : node;
  }

  const content = navigation ? visit(children) : children;
  return (
    <>
      {navigation && !placed && (
        <header className="col-span-full flex shrink-0 items-center px-1 pb-2" style={{ paddingTop: navigationInset }}>
          {navigation}
        </header>
      )}
      <Fragment>{content}</Fragment>
    </>
  );
}
