"use client";

import * as React from "react";
import { Drawer as DrawerPrimitive } from "vaul";

import { cn } from "@/lib/utils";
import { useExitLayerStore } from "@/hooks/useExitLayer";
import { useScrimSystemBars } from "@/hooks/useScrimSystemBars";

/** 让遮罩自己把抽屉关掉：部分机型/浏览器里 Radix 的 outside-pointerdown 判定会漏掉；
 * 同时传递 open 状态，在关闭退场动画期间立即释放穿透，避免返回后 500ms 内上滑无响应 */
const DrawerCloseContext = React.createContext<{
  close: () => void;
  open: boolean;
} | null>(null);

function releaseBodyPointerEventsIfIdle() {
  if (typeof document === "undefined") return;
  if (document.body.style.pointerEvents !== "none") return;
  const hasOpenModal = document.querySelector(
    '[data-slot="drawer-content"][data-state="open"], [data-slot="dialog-content"][data-state="open"]'
  );
  if (!hasOpenModal) {
    document.body.style.pointerEvents = "auto";
  }
}

function Drawer({
  open,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  const push = useExitLayerStore((s) => s.push);
  const pop = useExitLayerStore((s) => s.pop);
  const onOpenChangeRef = React.useRef(onOpenChange);
  const wasOpenRef = React.useRef(Boolean(open));
  React.useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });

  React.useEffect(() => {
    if (!open) return;
    const id = push({
      close: () => onOpenChangeRef.current?.(false),
    });
    return () => {
      pop(id);
    };
  }, [open, push, pop]);

  // 外部受控（如返回键退出栈）把 open 置为 false 时，vaul 内部的 onChange 不会执行，
  // Radix DismissableLayer 在 500ms 退场结束前仍会把 body.style.pointerEvents 锁成 none。
  // 仅在真正由打开切为关闭时检查解除，避免列表大量初始未展开抽屉挂载时全树扫 DOM。
  React.useEffect(() => {
    const isOpenNow = Boolean(open);
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpenNow;
    if (isOpenNow || !wasOpen) return;
    releaseBodyPointerEventsIfIdle();
    const raf = requestAnimationFrame(releaseBodyPointerEventsIfIdle);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const close = React.useCallback(() => {
    onOpenChangeRef.current?.(false);
  }, []);
  const isOpen = Boolean(open);
  const ctx = React.useMemo(() => ({ close, open: isOpen }), [close, isOpen]);

  return (
    <DrawerCloseContext.Provider value={ctx}>
      <DrawerPrimitive.Root
        data-slot="drawer"
        open={open}
        onOpenChange={onOpenChange}
        {...props}
      />
    </DrawerCloseContext.Provider>
  );
}

function DrawerTrigger({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerPortal({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerClose({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Close>) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerOverlay({
  className,
  style,
  onClick,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
  // 蒙层压到状态栏下方，期间图标必须是浅色
  useScrimSystemBars();
  const closeCtx = React.useContext(DrawerCloseContext);
  const isClosed = closeCtx ? !closeCtx.open : false;
  return (
    <DrawerPrimitive.Overlay
      data-slot="drawer-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:!pointer-events-none fixed inset-0 z-50 bg-black/50",
        className
      )}
      style={isClosed ? { ...style, pointerEvents: "none" } : style}
      {...props}
      // 点击遮罩直接关闭：Portal 沿 React 树冒泡到外层，不拦 click 会顺带触发外层点击。
      // 注意不能用 stopPropagation 拦 touchstart/pointerdown —— 那会截断原生冒泡到
      // document，让 react-remove-scroll 收不到 touchstart 起点，抽屉内列表就无法滚动。
      // 外层手势/长按改由 isInsideOverlayLayer(target) 按来源跳过。
      onClick={(e) => {
        onClick?.(e);
        e.stopPropagation();
        closeCtx?.close();
      }}
    />
  );
}

function DrawerContent({
  className,
  style,
  children,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content>) {
  const closeCtx = React.useContext(DrawerCloseContext);
  const isClosed = closeCtx ? !closeCtx.open : false;
  return (
    <DrawerPortal data-slot="drawer-portal">
      <DrawerOverlay />
      <DrawerPrimitive.Content
        data-slot="drawer-content"
        className={cn(
          "group/drawer-content bg-background fixed z-50 flex h-auto flex-col data-[state=closed]:!pointer-events-none",
          "data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[80vh] data-[vaul-drawer-direction=top]:rounded-b-lg data-[vaul-drawer-direction=top]:border-b",
          "data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-[var(--kb-inset,0px)] data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[80vh] data-[vaul-drawer-direction=bottom]:rounded-t-lg data-[vaul-drawer-direction=bottom]:border-t data-[vaul-drawer-direction=bottom]:pb-[calc(0.4rem+var(--safe-area-bottom))]",
          "data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:border-l data-[vaul-drawer-direction=right]:sm:max-w-sm",
          "data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:border-r data-[vaul-drawer-direction=left]:sm:max-w-sm",
          className
        )}
        style={isClosed ? { ...style, pointerEvents: "none" } : style}
        {...props}
      >
        {/* 拖动条：对齐 iOS sheet grabber 的细长比例（36×4px，中性灰） */}
        <div className="bg-muted-foreground/25 mx-auto mt-3 hidden h-1 w-9 shrink-0 rounded-full group-data-[vaul-drawer-direction=bottom]/drawer-content:block" />
        {children}
      </DrawerPrimitive.Content>
    </DrawerPortal>
  );
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-header"
      className={cn(
        "flex flex-col gap-0.5 p-4 group-data-[vaul-drawer-direction=bottom]/drawer-content:text-center group-data-[vaul-drawer-direction=top]/drawer-content:text-center md:gap-1.5 md:text-left",
        className
      )}
      {...props}
    />
  );
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function DrawerTitle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      className={cn("text-lg text-foreground font-semibold", className)}
      {...props}
    />
  );
}

function DrawerDescription({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return (
    <DrawerPrimitive.Description
      data-slot="drawer-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
};
