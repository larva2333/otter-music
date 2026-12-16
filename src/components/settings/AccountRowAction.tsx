import { Loader2 } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";

interface AccountRowActionProps {
  loggedIn: boolean;
  avatarUrl?: string;
  alt?: string;
  fallback: string;
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
}

/**
 * 账号列表行右侧的统一操作位：
 * 固定同宽并居中，保证头像与「登录」按钮在多行之间保持同一垂直中心线。
 */
export function AccountRowAction({
  loggedIn,
  avatarUrl,
  alt,
  fallback,
  onClick,
  loading = false,
  disabled = false,
}: AccountRowActionProps) {
  return (
    <div className="flex w-8 shrink-0 items-center justify-center">
      {loggedIn ? (
        <Avatar
          className="h-9 w-9 shrink-0 cursor-pointer transition-opacity hover:opacity-80"
          onClick={onClick}
        >
          {avatarUrl ? (
            <AvatarImage src={avatarUrl} alt={alt || fallback} />
          ) : null}
          <AvatarFallback>{fallback}</AvatarFallback>
        </Avatar>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={onClick}
          disabled={disabled}
          className="h-7 shrink-0 gap-1 px-2.5 text-xs whitespace-nowrap"
        >
          {loading && <Loader2 className="mr-0.5 h-3 w-3 animate-spin" />}
          登录
        </Button>
      )}
    </div>
  );
}
