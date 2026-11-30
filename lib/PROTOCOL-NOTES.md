# dsh-dingtalk-scheduler — Remote method marker protocol notes.
#
# NOT RUNTIME CODE. Documents the exact wire/protocol facts this plugin relies
# on, extracted from the installed DSH 0.2.2-rc.5 sources
# (@deepseek-ai/dsh-typert-protocol/src/index.ts and
# @deepseek-ai/dsh-api-gateway/src/index.ts), so the plugin can participate in
# the SRC Remote path with ZERO imports of DSH packages.
#
# Why zero imports: the plugin is pnpm-linked into user profiles whose hoisted
# node_modules differ per machine; importing @deepseek-ai/dsh-typert-protocol
# or zod by bare specifier is not portable. The protocol below is consumed
# structurally (a plain string key on the prototype, not a module identity),
# so hand-attaching it is safe and cross-realm stable.
#
# 1. Method marker storage
#    Key:   property '@deepseek-ai/dsh-typert-protocol/remote-methods'
#           (OWN property of the class prototype, configurable, non-enumerable
#           via defineProperty)
#    Value: Object.freeze({
#             version: 1,
#             methods: Object.freeze([Object.freeze({
#               method: '<real method name>',        // string
#               invocation: Object.freeze({ kind: 'direct' }),
#               // exportName / mode / resources omitted when not needed
#             })]),
#           })
#    Validation on read (readRemoteMethodDescriptor): value must be an object,
#    version === 1, methods must be an array. Markers are read through
#    remoteMethods(service) => Object.getPrototypeOf(service) => the descriptor
#    above, so instance methods inherit class-prototype markers.
#
# 2. Gateway SRC claim + invocation (dsh-api-gateway)
#    * claimsEndpoint -> collectSrcClaims(): for every Cordis service prop,
#      reads receiver.typertRemote and adds endpointOf(namespace,
#      exportName ?? method) for every marker.
#    * resolveDescriptor(): strict registry first; if never seen, falls back to
#      resolveSrcDescriptor() which matches binding.namespace and marker
#      exportName ?? method.
#    * srcDescriptor(): parameter names come from the real function signature
#      (methodParameterNames); each business parameter becomes
#      { name, wire: name, source: 'json', codec: { mode: 'src-json' } };
#      result is { mode: 'src-json' }; a trailing 'signal' parameter becomes
#      cancellation (must be the FINAL parameter).
#    * readBinding() requires typertRemote to equal
#      { service: <the service object>, serviceKey: <cordis service key>,
#        namespace: <wire namespace> }.
#
# 3. Loader safety (the root cause of the 2026-11-30 cold-boot crashes)
#    dsh-typert-loader scans packages exporting './typert' and validates each
#    invocation strictly: parameter.source must be 'json'|'lookup' and codecs
#    must be strict ({ mode: 'strict', ... }) — src-json manifests are
#    REJECTED, aggregated into the loader's activation throw at cold boot
#    (hot attach only logs). This plugin therefore exports NO './typert'
#    artifact: the loader skips it silently and the SRC path above serves all
#    endpoints.
