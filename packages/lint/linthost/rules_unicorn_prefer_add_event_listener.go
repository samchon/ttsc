// unicorn/prefer-add-event-listener: assigning a function to an
// `on*` DOM property (`el.onclick = …`) installs at most one handler
// — any prior assignment is silently overwritten. `addEventListener`
// composes: every listener that registers receives the event, and
// `removeEventListener` revokes exactly the listener that was added.
// The property-assignment form is therefore a fragile shape that the
// rule encourages replacing with the explicit listener API.
//
// AST-only: visit each `BinaryExpression`, restrict to `=` assignments
// whose LHS is a property access, and match the handler properties that
// the web platform defines (so unrelated names like `once`, `online` or
// `onClickHandler` don't fire). The
// assignment node itself is reported so the diagnostic underlines the
// statement the reader needs to rewrite. A file that loads `koa` or `sax` is
// left alone: their objects have `on*` properties and no `addEventListener`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-add-event-listener.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferAddEventListener struct{}

func (unicornPreferAddEventListener) Name() string { return "unicorn/prefer-add-event-listener" }
func (unicornPreferAddEventListener) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (unicornPreferAddEventListener) Check(ctx *Context, node *shimast.Node) {
  bin := node.AsBinaryExpression()
  if bin == nil || bin.OperatorToken == nil {
    return
  }
  if bin.OperatorToken.Kind != shimast.KindEqualsToken {
    return
  }
  lhs := stripParens(bin.Left)
  if lhs == nil || lhs.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := lhs.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  name := identifierText(access.Name())
  if !isUnicornOnEventName(name) || unicornLoadsForeignHandlers(ctx) {
    return
  }
  ctx.Report(node, "Prefer `addEventListener` / `removeEventListener` over assigning to `on*` properties.")
}

type unicornForeignHandlersKey struct{}

// unicornLoadsForeignHandlers reports whether the file loads a package whose
// `on*` properties belong to no event target.
func unicornLoadsForeignHandlers(ctx *Context) bool {
  if cached, ok := ctx.fileValue(unicornForeignHandlersKey{}); ok {
    return cached.(bool)
  }
  loads := false
  forEachFileNodeOf(ctx, []shimast.Kind{shimast.KindImportDeclaration, shimast.KindCallExpression}, func(node *shimast.Node) {
    var specifier *shimast.Node
    if node.Kind == shimast.KindImportDeclaration {
      specifier = node.AsImportDeclaration().ModuleSpecifier
    } else if arguments := node.Arguments(); len(arguments) == 1 && readsRequire(node.Expression()) {
      specifier = arguments[0]
    }
    switch stringLiteralText(specifier) {
    case "koa", "sax":
      loads = true
    }
  })
  ctx.setFileValue(unicornForeignHandlersKey{}, loads)
  return loads
}

// unicornEventNames are the events for which an object of the web platform has
// an `on<event>` property.
var unicornEventNames = func() map[string]struct{} {
  names := map[string]struct{}{}
  for _, name := range strings.Fields(`
    abort activate addsourcebuffer addstream addtrack afterprint animationcancel
    animationend animationiteration animationstart appinstalled audioend
    audioprocess audiostart auxclick beforeinput beforeinstallprompt beforematch
    beforeprint beforetoggle beforeunload beforexrselect blocked blur boundary
    bufferedamountlow cancel canplay canplaythrough change characteristicvaluechanged
    chargingchange chargingtimechange click close command compassneedscalibration
    complete connect connecting connectionstatechange contentvisibilityautostatechange
    contextlost contextmenu contextrestored controllerchange copy cuechange
    currententrychange cut dataavailable datachannel dblclick devicechange
    devicemotion deviceorientation deviceorientationabsolute dischargingtimechange
    disconnect dispose dominantspeakerchange drag dragend dragenter dragleave dragover
    dragstart drop durationchange emptied encrypted end ended enter
    enterpictureinpicture error exit fetch finish focus formdata
    freeze fullscreenchange fullscreenerror gamepadconnected gamepaddisconnected
    gatheringstatechange gesturechange gestureend gesturestart gotpointercapture
    hashchange icecandidate icecandidateerror iceconnectionstatechange
    icegatheringstatechange input inputreport inputsourceschange install invalid
    keydown keypress keystatuseschange keyup languagechange leave
    leavepictureinpicture levelchange load loadeddata loadedmetadata loadend loading
    loadingdone loadingerror loadstart lostpointercapture mark message messageerror
    midimessage mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup
    mousewheel mute navigate navigateerror navigatesuccess negotiationneeded nomatch
    notificationclick notificationclose offline online open orientationchange pagehide
    pagereveal pageshow pageswap paste pause play playing pointercancel pointerdown
    pointerenter pointerleave pointerlockchange pointerlockerror pointermove pointerout
    pointerover pointerrawupdate pointerup popstate prerenderingchange processorerror
    progress push pushsubscriptionchange ratechange reading readingerror
    readystatechange redraw reflectionchange rejectionhandled release remove
    removesourcebuffer removetrack reset resize resourcetimingbufferfull result resume
    scroll scrollend scrollsnapchange scrollsnapchanging search
    securitypolicyviolation seeked seeking select selectedcandidatepairchange
    selectend selectionchange selectstart shippingaddresschange show signalingstatechange
    slotchange soundend soundstart sourceclose sourceended sourceopen speechend
    speechstart squeeze squeezeend squeezestart stalled start statechange stop storage
    submit success suspend sync terminate textformatupdate textupdate timeout
    timeupdate timezonechange toggle tonechange touchcancel touchend touchmove
    touchstart track transitioncancel transitionend transitionrun transitionstart
    uncapturederror unhandledrejection unload unmute update updateend updatefound
    updatestart upgradeneeded versionchange visibilitychange voiceschanged volumechange
    vrdisplayactivate vrdisplayconnect vrdisplaydeactivate vrdisplaydisconnect
    vrdisplaypresentchange waiting waitingforkey wheel
  `) {
    names[name] = struct{}{}
  }
  return names
}()

// isUnicornOnEventName reports whether `name` is the handler property of an
// event of the web platform.
func isUnicornOnEventName(name string) bool {
  event, ok := strings.CutPrefix(name, "on")
  if !ok {
    return false
  }
  _, ok = unicornEventNames[event]
  return ok
}

func init() {
  Register(unicornPreferAddEventListener{})
}
