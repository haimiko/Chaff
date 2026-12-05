#!/usr/bin/env python3
"""Generates Chaff.xcodeproj (app + hosted unit tests) from the folder layout.

There is no XcodeGen on the build machine, so the project file is written here, deterministically:
run it after adding or removing a Swift file, and commit the result.

    python ios/tools/gen_xcodeproj.py
"""
import hashlib
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # ios/
PROJ = os.path.join(ROOT, "Chaff.xcodeproj")

BUNDLE_ID = "app.chaff.ios"
VERSION = "0.1.0"
BUILD = "1"
DEPLOYMENT = "17.0"
# Paths compiled into binaries (#file, debug info) are rewritten from the build folder to /chaff,
# so nothing about the build machine ends up in the app. The build script builds in this folder.
BUILD_ROOT = "/private/tmp/chaff-ios"


def oid(*parts):
    return hashlib.md5("/".join(parts).encode()).hexdigest()[:24].upper()


def swift_files(rel):
    d = os.path.join(ROOT, rel)
    return sorted(f for f in os.listdir(d) if f.endswith(".swift"))


def q(s):
    """Quotes a pbxproj string when needed."""
    if s and all(c.isalnum() or c in "._/" for c in s) and not s.startswith("."):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


objects = {}  # id -> (isa, dict)


def add(i, isa, **fields):
    objects[i] = (isa, fields)
    return i


def fileref(path, name, ftype, source_tree="<group>", folder=False):
    i = oid("ref", path)
    f = {"lastKnownFileType": ftype, "path": name, "sourceTree": source_tree}
    if folder:
        f = {"lastKnownFileType": "folder", "path": name, "sourceTree": source_tree}
    return add(i, "PBXFileReference", **f)


def group(path, name, children, has_path=True):
    i = oid("group", path)
    f = {"children": children, "sourceTree": "<group>"}
    if has_path:
        f["path"] = name
    else:
        f["name"] = name
    return add(i, "PBXGroup", **f)


def buildfile(target, ref, path):
    return add(oid("build", target, path), "PBXBuildFile", fileRef=ref)


# ---- files ---------------------------------------------------------------------------------------

app_sources = []  # (buildfile ids)
app_resources = []
test_sources = []
test_resources = []

sub_groups = []
for sub in ["Engine", "Platform", "UI"]:
    refs = []
    for f in swift_files(os.path.join("Chaff", sub)):
        p = f"Chaff/{sub}/{f}"
        r = fileref(p, f, "sourcecode.swift")
        refs.append(r)
        app_sources.append(buildfile("app", r, p))
    sub_groups.append(group(f"Chaff/{sub}", sub, refs))

data_ref = fileref("Chaff/ChaffData", "ChaffData", "folder", folder=True)
assets_ref = fileref("Chaff/Assets.xcassets", "Assets.xcassets", "folder.assetcatalog")
plist_ref = fileref("Chaff/Info.plist", "Info.plist", "text.plist.xml")
app_resources.append(buildfile("app", data_ref, "Chaff/ChaffData"))
app_resources.append(buildfile("app", assets_ref, "Chaff/Assets.xcassets"))
app_group = group("Chaff", "Chaff", sub_groups + [data_ref, assets_ref, plist_ref])

test_refs = []
for f in swift_files("ChaffTests"):
    p = f"ChaffTests/{f}"
    r = fileref(p, f, "sourcecode.swift")
    test_refs.append(r)
    test_sources.append(buildfile("tests", r, p))
fixture_ref = fileref("ChaffTests/Fixture", "Fixture", "folder", folder=True)
test_resources.append(buildfile("tests", fixture_ref, "ChaffTests/Fixture"))
test_group = group("ChaffTests", "ChaffTests", test_refs + [fixture_ref])

app_product = add(oid("product", "Chaff.app"), "PBXFileReference",
                  explicitFileType="wrapper.application", includeInIndex="0", path="Chaff.app", sourceTree="BUILT_PRODUCTS_DIR")
test_product = add(oid("product", "ChaffTests.xctest"), "PBXFileReference",
                   explicitFileType="wrapper.cfbundle", includeInIndex="0", path="ChaffTests.xctest", sourceTree="BUILT_PRODUCTS_DIR")
products_group = group("Products", "Products", [app_product, test_product], has_path=False)
main_group = add(oid("group", "<main>"), "PBXGroup", children=[app_group, test_group, products_group], sourceTree="<group>")

# ---- build phases ----------------------------------------------------------------------------------

def phases(target, sources, resources):
    s = add(oid("phase", target, "sources"), "PBXSourcesBuildPhase", buildActionMask="2147483647", files=sources, runOnlyForDeploymentPostprocessing="0")
    f = add(oid("phase", target, "frameworks"), "PBXFrameworksBuildPhase", buildActionMask="2147483647", files=[], runOnlyForDeploymentPostprocessing="0")
    r = add(oid("phase", target, "resources"), "PBXResourcesBuildPhase", buildActionMask="2147483647", files=resources, runOnlyForDeploymentPostprocessing="0")
    return [s, f, r]

# ---- build settings ------------------------------------------------------------------------------

common = {
    "ALWAYS_SEARCH_USER_PATHS": "NO",
    "CHAFF_BUILD_ROOT": BUILD_ROOT,
    "CLANG_ENABLE_MODULES": "YES",
    "CLANG_ENABLE_OBJC_ARC": "YES",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": BUILD,
    "ENABLE_STRICT_OBJC_MSGSEND": "YES",
    "GCC_C_LANGUAGE_STANDARD": "gnu17",
    "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT,
    "MARKETING_VERSION": VERSION,
    # /private/tmp is also reached as /tmp, so both spellings are mapped.
    "CHAFF_BUILD_ROOT_SHORT": BUILD_ROOT.replace("/private/tmp/", "/tmp/"),
    "OTHER_CFLAGS": ["$(inherited)", "-fdebug-prefix-map=$(CHAFF_BUILD_ROOT)=/chaff", "-ffile-prefix-map=$(CHAFF_BUILD_ROOT)=/chaff",
                     "-fdebug-prefix-map=$(CHAFF_BUILD_ROOT_SHORT)=/chaff", "-ffile-prefix-map=$(CHAFF_BUILD_ROOT_SHORT)=/chaff"],
    "OTHER_SWIFT_FLAGS": ["$(inherited)", "-debug-prefix-map", "$(CHAFF_BUILD_ROOT)=/chaff", "-file-prefix-map", "$(CHAFF_BUILD_ROOT)=/chaff",
                          "-debug-prefix-map", "$(CHAFF_BUILD_ROOT_SHORT)=/chaff", "-file-prefix-map", "$(CHAFF_BUILD_ROOT_SHORT)=/chaff"],
    "SDKROOT": "iphoneos",
    "SWIFT_STRICT_CONCURRENCY": "minimal",
    "SWIFT_VERSION": "5.0",
    "TARGETED_DEVICE_FAMILY": "1,2",
}
project_debug = dict(common, **{
    "DEBUG_INFORMATION_FORMAT": "dwarf",
    "ENABLE_TESTABILITY": "YES",
    "GCC_OPTIMIZATION_LEVEL": "0",
    "ONLY_ACTIVE_ARCH": "YES",
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG",
    "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
    "GCC_PREPROCESSOR_DEFINITIONS": ["DEBUG=1", "$(inherited)"],
})
project_release = dict(common, **{
    # No dSYMs: debug information is not shipped, and symbols are stripped from the app.
    "DEBUG_INFORMATION_FORMAT": "dwarf",
    "COPY_PHASE_STRIP": "YES",
    "DEPLOYMENT_POSTPROCESSING": "YES",
    "STRIP_INSTALLED_PRODUCT": "YES",
    "STRIP_STYLE": "all",
    "SWIFT_COMPILATION_MODE": "wholemodule",
    "SWIFT_OPTIMIZATION_LEVEL": "-O",
    "VALIDATE_PRODUCT": "YES",
})
app_settings = {
    "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
    "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
    "INFOPLIST_FILE": "Chaff/Info.plist",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks"],
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID,
    "PRODUCT_NAME": "Chaff",
    "GENERATE_INFOPLIST_FILE": "NO",
}
test_settings = {
    "BUNDLE_LOADER": "$(TEST_HOST)",
    "GENERATE_INFOPLIST_FILE": "YES",
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID + ".tests",
    "PRODUCT_NAME": "ChaffTests",
    "TEST_HOST": "$(BUILT_PRODUCTS_DIR)/Chaff.app/Chaff",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks", "@loader_path/Frameworks"],
}


def config_list(owner, debug, release):
    d = add(oid("config", owner, "Debug"), "XCBuildConfiguration", buildSettings=debug, name="Debug")
    r = add(oid("config", owner, "Release"), "XCBuildConfiguration", buildSettings=release, name="Release")
    return add(oid("configlist", owner), "XCConfigurationList", buildConfigurations=[d, r],
               defaultConfigurationIsVisible="0", defaultConfigurationName="Release")

# ---- targets -------------------------------------------------------------------------------------

project_id = oid("project")
app_target = oid("target", "Chaff")
test_target = oid("target", "ChaffTests")

add(app_target, "PBXNativeTarget",
    buildConfigurationList=config_list("Chaff", app_settings, app_settings),
    buildPhases=phases("app", app_sources, app_resources), buildRules=[], dependencies=[],
    name="Chaff", productName="Chaff", productReference=app_product, productType="com.apple.product-type.application")

proxy = add(oid("proxy", "ChaffTests"), "PBXContainerItemProxy", containerPortal=project_id, proxyType="1",
            remoteGlobalIDString=app_target, remoteInfo="Chaff")
dep = add(oid("dependency", "ChaffTests"), "PBXTargetDependency", target=app_target, targetProxy=proxy)
add(test_target, "PBXNativeTarget",
    buildConfigurationList=config_list("ChaffTests", test_settings, test_settings),
    buildPhases=phases("tests", test_sources, test_resources), buildRules=[], dependencies=[dep],
    name="ChaffTests", productName="ChaffTests", productReference=test_product, productType="com.apple.product-type.bundle.unit-test")

add(project_id, "PBXProject",
    attributes={"BuildIndependentTargetsInParallel": "1", "LastSwiftUpdateCheck": "2600", "LastUpgradeCheck": "2600",
                "TargetAttributes": {test_target: {"TestTargetID": app_target}}},
    buildConfigurationList=config_list("project", project_debug, project_release),
    compatibilityVersion='"Xcode 14.0"', developmentRegion="en", hasScannedForEncodings="0",
    knownRegions=["en", "Base"], mainGroup=main_group, productRefGroup=products_group,
    projectDirPath='""', projectRoot='""', targets=[app_target, test_target])

# ---- writer --------------------------------------------------------------------------------------

def value(v, indent):
    pad = "\t" * indent
    if isinstance(v, dict):
        out = "{\n"
        for k in sorted(v):
            out += f"{pad}\t{q(k)} = {value(v[k], indent + 1)};\n"
        return out + pad + "}"
    if isinstance(v, list):
        out = "(\n"
        for x in v:
            out += f"{pad}\t{value(x, indent + 1)},\n"
        return out + pad + ")"
    s = str(v)
    if s.startswith('"') and s.endswith('"') and len(s) >= 2:
        return s
    return q(s)


def write():
    lines = ["// !$*UTF8*$!", "{", "\tarchiveVersion = 1;", "\tclasses = {", "\t};", "\tobjectVersion = 56;", "\tobjects = {"]
    by_isa = {}
    for i, (isa, f) in objects.items():
        by_isa.setdefault(isa, []).append((i, f))
    for isa in sorted(by_isa):
        lines.append("")
        lines.append(f"/* Begin {isa} section */")
        for i, f in sorted(by_isa[isa]):
            body = dict(f)
            body["isa"] = isa
            lines.append(f"\t\t{i} = {value(body, 2)};")
        lines.append(f"/* End {isa} section */")
    lines += ["\t};", f"\trootObject = {project_id};", "}", ""]
    os.makedirs(PROJ, exist_ok=True)
    with open(os.path.join(PROJ, "project.pbxproj"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines))


SCHEME = f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "2600" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{app_target}" BuildableName = "Chaff.app" BlueprintName = "Chaff" ReferencedContainer = "container:Chaff.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference skipped = "NO">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{test_target}" BuildableName = "ChaffTests.xctest" BlueprintName = "ChaffTests" ReferencedContainer = "container:Chaff.xcodeproj">
            </BuildableReference>
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" debugServiceExtension = "internal" allowLocationSimulation = "NO">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{app_target}" BuildableName = "Chaff.app" BlueprintName = "Chaff" ReferencedContainer = "container:Chaff.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release" shouldUseLaunchSchemeArgsEnv = "YES" savedToolIdentifier = "" useCustomWorkingDirectory = "NO" debugDocumentVersioning = "YES">
   </ProfileAction>
   <AnalyzeAction buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
"""


def write_scheme():
    d = os.path.join(PROJ, "xcshareddata", "xcschemes")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "Chaff.xcscheme"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(SCHEME)


if __name__ == "__main__":
    write()
    write_scheme()
    print(f"wrote {os.path.relpath(PROJ, os.getcwd())}: {len(app_sources)} app sources, {len(test_sources)} test sources")
    sys.exit(0)
