// Rugged SVG offroad controls: MetallicPedal (BRAKE / GAS) and geared FlipDialButton (BACK / FRONT).
import React, { memo } from 'react';
import Svg, {
  Circle,
  Defs,
  G,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText,
} from 'react-native-svg';

export const PEDAL_W = 128;
export const PEDAL_H = 84;
export const FLIP_DIAL_SIZE = 76;

const TEETH_ANGLES = Array.from({ length: 12 }, (_, i) => i * 30);

export const MetallicPedalArt = memo(function MetallicPedalArt({
  label,
  variant = 'gas',
  width = PEDAL_W,
  height = PEDAL_H,
}: {
  label: string;
  variant?: 'gas' | 'brake';
  width?: number;
  height?: number;
}) {
  const isGas = variant === 'gas';
  const colors = isGas
    ? {
        top: '#52E05C',
        mid: '#28B436',
        bot: '#146E1E',
        edge: '#0C4712',
        tread: '#166820',
      }
    : {
        top: '#FF5E5E',
        mid: '#D92626',
        bot: '#8A1111',
        edge: '#520707',
        tread: '#7A1212',
      };

  // Slanted offroad pedal silhouette (angled outer corner)
  const outerPoints = isGas
    ? '12,4 124,4 124,62 104,76 12,76'
    : '4,4 116,4 116,76 24,76 4,62';

  const innerPoints = isGas
    ? '17,9 119,9 119,59 101,71 17,71'
    : '9,9 111,9 111,71 27,71 9,59';

  return (
    <Svg width={width} height={height} viewBox="0 0 128 84">
      <Defs>
        <LinearGradient id={`grad-${variant}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor={colors.top} />
          <Stop offset="50%" stopColor={colors.mid} />
          <Stop offset="100%" stopColor={colors.bot} />
        </LinearGradient>
        <LinearGradient id={`metalBolt-${variant}`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0%" stopColor="#F4F6F8" />
          <Stop offset="100%" stopColor="#7C858E" />
        </LinearGradient>
      </Defs>

      {/* 3D Bottom Shadow Extrusion */}
      <G transform="translate(0, 6)">
        <Polygon points={outerPoints} fill={colors.edge} />
      </G>

      {/* Main Metallic Plate */}
      <Polygon
        points={outerPoints}
        fill={`url(#grad-${variant})`}
        stroke="#1B1F23"
        strokeWidth="2.5"
      />

      {/* Inner Bevel Highlight */}
      <Polygon
        points={innerPoints}
        fill="none"
        stroke="rgba(255,255,255,0.35)"
        strokeWidth="1.5"
      />

      {/* Grip Treads */}
      {isGas ? (
        <G stroke={colors.tread} strokeWidth="3.5" strokeLinecap="round" opacity="0.75">
          <Path d="M 32 16 L 42 26" />
          <Path d="M 48 16 L 58 26" />
          <Path d="M 64 16 L 74 26" />
          <Path d="M 80 16 L 90 26" />
          <Path d="M 32 54 L 42 64" />
          <Path d="M 48 54 L 58 64" />
          <Path d="M 64 54 L 74 64" />
          <Path d="M 80 54 L 90 64" />
        </G>
      ) : (
        <G>
          <Rect x="32" y="16" width="56" height="5" rx="2.5" fill="#9AA3AB" stroke="#222" strokeWidth="1" />
          <Rect x="32" y="59" width="56" height="5" rx="2.5" fill="#9AA3AB" stroke="#222" strokeWidth="1" />
        </G>
      )}

      {/* 4 Corner Hex Bolts */}
      <Circle cx={isGas ? 24 : 16} cy="16" r="4" fill={`url(#metalBolt-${variant})`} stroke="#222" strokeWidth="1" />
      <Circle cx={isGas ? 111 : 103} cy="16" r="4" fill={`url(#metalBolt-${variant})`} stroke="#222" strokeWidth="1" />
      <Circle cx={isGas ? 24 : 28} cy="64" r="4" fill={`url(#metalBolt-${variant})`} stroke="#222" strokeWidth="1" />
      <Circle cx={isGas ? 98 : 103} cy="64" r="4" fill={`url(#metalBolt-${variant})`} stroke="#222" strokeWidth="1" />

      {/* Bold Stamped Label */}
      <SvgText
        x={isGas ? '68' : '60'}
        y="47"
        fontSize="21"
        fontWeight="900"
        fill="#111"
        textAnchor="middle"
        letterSpacing="1"
        dy="2"
      >
        {label}
      </SvgText>
      <SvgText
        x={isGas ? '68' : '60'}
        y="47"
        fontSize="21"
        fontWeight="900"
        fill="#FFFFFF"
        stroke="#1A1A1A"
        strokeWidth="0.8"
        textAnchor="middle"
        letterSpacing="1"
      >
        {label}
      </SvgText>
    </Svg>
  );
});

export const FlipDialArt = memo(function FlipDialArt({
  direction = 'back',
  size = FLIP_DIAL_SIZE,
}: {
  direction?: 'back' | 'front';
  size?: number;
}) {
  const isBack = direction === 'back';
  const colors = isBack
    ? {
        light: '#4CC3FF',
        main: '#1278D6',
        dark: '#083E78',
        rim: '#05274D',
      }
    : {
        light: '#FFB84D',
        main: '#E67300',
        dark: '#8F3F00',
        rim: '#592500',
      };

  return (
    <Svg width={size} height={size} viewBox="0 0 84 84">
      <Defs>
        <RadialGradient id={`dial-${direction}`} cx="40%" cy="30%" r="70%">
          <Stop offset="0%" stopColor={colors.light} />
          <Stop offset="60%" stopColor={colors.main} />
          <Stop offset="100%" stopColor={colors.dark} />
        </RadialGradient>
      </Defs>

      {/* 3D Shadow Base */}
      <Circle cx="42" cy="46" r="37" fill={colors.rim} />

      {/* Gear Teeth Ring */}
      <G transform="translate(42, 42)">
        {TEETH_ANGLES.map((angle) => (
          <Rect
            key={angle}
            x="-4"
            y="-39"
            width="8"
            height="6"
            rx="1.5"
            fill={colors.dark}
            stroke="#1A1A1A"
            strokeWidth="1.2"
            transform={`rotate(${angle})`}
          />
        ))}
      </G>

      {/* Outer Bezel */}
      <Circle
        cx="42"
        cy="42"
        r="35"
        fill={`url(#dial-${direction})`}
        stroke="#1A1A1A"
        strokeWidth="2.2"
      />

      {/* Inner Machined Ring */}
      <Circle
        cx="42"
        cy="42"
        r="28"
        fill="none"
        stroke="rgba(255,255,255,0.4)"
        strokeWidth="1.5"
      />

      {/* Curved Rotation Arrow */}
      {isBack ? (
        <Path
          d="M 55 38 A 14 14 0 0 0 30 33 L 26 28 L 25 40 L 37 39 L 33 35 A 9 9 0 0 1 50 38 Z"
          fill="#FFFFFF"
          stroke="#1A1A1A"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      ) : (
        <Path
          d="M 29 38 A 14 14 0 0 1 54 33 L 58 28 L 59 40 L 47 39 L 51 35 A 9 9 0 0 0 34 38 Z"
          fill="#FFFFFF"
          stroke="#1A1A1A"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      )}

      {/* Label */}
      <SvgText
        x="42"
        y="58"
        fontSize="11.5"
        fontWeight="900"
        fill="#FFFFFF"
        stroke="#111"
        strokeWidth="0.6"
        textAnchor="middle"
        letterSpacing="0.5"
      >
        {isBack ? 'BACK' : 'FRONT'}
      </SvgText>
    </Svg>
  );
});
