import {
  AppsListRegular,
  ArchiveRegular,
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  ArrowUploadRegular,
  CheckmarkRegular,
  ChevronDownRegular,
  ChevronLeftRegular,
  ChevronRightRegular,
  ClipboardPasteRegular,
  CopyRegular,
  DeleteRegular,
  DismissRegular,
  DocumentRegular,
  EyeOffRegular,
  EyeRegular,
  FlashRegular,
  type FluentIconsProps,
  FolderRegular,
  HomeRegular,
  ImageRegular,
  InfoRegular,
  MusicNote2Regular,
  OpenRegular,
  PanelLeftContractRegular,
  PauseRegular,
  PlayRegular,
  SearchRegular,
  SendRegular,
  SettingsRegular,
  SquareMultipleRegular,
  SquareRegular,
  SubtractRegular,
  VideoRegular,
  WeatherMoonRegular,
  WeatherSunnyRegular,
} from "@fluentui/react-icons";

type IconProps = FluentIconsProps;

export function TelegramSendIcon(props: IconProps) {
  return <SendRegular {...props} />;
}

export function HomeIcon(props: IconProps) {
  return <HomeRegular {...props} />;
}

export function ChannelsIcon(props: IconProps) {
  return <AppsListRegular {...props} />;
}

export function DownloadIcon(props: IconProps) {
  return <ArrowDownloadRegular {...props} />;
}

export function UploadIcon(props: IconProps) {
  return <ArrowUploadRegular {...props} />;
}

export function FolderIcon(props: IconProps) {
  return <FolderRegular {...props} />;
}

export function BoltIcon(props: IconProps) {
  return <FlashRegular {...props} />;
}

export function RefreshIcon(props: IconProps) {
  return <ArrowClockwiseRegular {...props} />;
}

export function PauseIcon(props: IconProps) {
  return <PauseRegular {...props} />;
}

export function PlayIcon(props: IconProps) {
  return <PlayRegular {...props} />;
}

export function TrashIcon(props: IconProps) {
  return <DeleteRegular {...props} />;
}

export function EyeIcon({
  off = false,
  ...rest
}: IconProps & { off?: boolean }) {
  return off ? <EyeOffRegular {...rest} /> : <EyeRegular {...rest} />;
}

export function VideoFileIcon(props: IconProps) {
  return <VideoRegular {...props} />;
}

export function DocumentFileIcon(props: IconProps) {
  return <DocumentRegular {...props} />;
}

export function ArchiveFileIcon(props: IconProps) {
  return <ArchiveRegular {...props} />;
}

export function PhotoFileIcon(props: IconProps) {
  return <ImageRegular {...props} />;
}

export function AudioFileIcon(props: IconProps) {
  return <MusicNote2Regular {...props} />;
}

export function SearchIcon(props: IconProps) {
  return <SearchRegular {...props} />;
}

export function SunIcon(props: IconProps) {
  return <WeatherSunnyRegular {...props} />;
}

export function MoonIcon(props: IconProps) {
  return <WeatherMoonRegular {...props} />;
}

export function SidebarCollapseIcon(props: IconProps) {
  return <PanelLeftContractRegular {...props} />;
}

export function SettingsIcon(props: IconProps) {
  return <SettingsRegular {...props} />;
}

export function CopyIcon(props: IconProps) {
  return <CopyRegular {...props} />;
}

export function PasteIcon(props: IconProps) {
  return <ClipboardPasteRegular {...props} />;
}

export function ExternalLinkIcon(props: IconProps) {
  return <OpenRegular {...props} />;
}

export function InfoIcon(props: IconProps) {
  return <InfoRegular {...props} />;
}

export function MinimizeIcon(props: IconProps) {
  return <SubtractRegular {...props} />;
}

export function MaximizeIcon(props: IconProps) {
  return <SquareRegular {...props} />;
}

export function RestoreIcon(props: IconProps) {
  return <SquareMultipleRegular {...props} />;
}

export function CloseIcon(props: IconProps) {
  return <DismissRegular {...props} />;
}

export function CheckIcon(props: IconProps) {
  return <CheckmarkRegular {...props} />;
}

export function ChevronDownIcon(props: IconProps) {
  return <ChevronDownRegular {...props} />;
}

export function BackIcon(props: IconProps) {
  return <ChevronLeftRegular {...props} />;
}

export function ForwardIcon(props: IconProps) {
  return <ChevronRightRegular {...props} />;
}
