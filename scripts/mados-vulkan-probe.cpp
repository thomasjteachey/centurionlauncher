#define WIN32_LEAN_AND_MEAN
#define VK_USE_PLATFORM_WIN32_KHR
#include <windows.h>
#include <vulkan/vulkan.h>

#include <cstring>
#include <vector>

int main() {
    HMODULE loader = LoadLibraryExW(L"vulkan-1.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!loader) {
        return 1;
    }
    auto get = reinterpret_cast<PFN_vkGetInstanceProcAddr>(GetProcAddress(loader, "vkGetInstanceProcAddr"));
    if (!get) {
        FreeLibrary(loader);
        return 1;
    }
    auto create = reinterpret_cast<PFN_vkCreateInstance>(get(nullptr, "vkCreateInstance"));
    if (!create) {
        FreeLibrary(loader);
        return 1;
    }

    const char* extensions[] = {VK_KHR_SURFACE_EXTENSION_NAME, VK_KHR_WIN32_SURFACE_EXTENSION_NAME};
    VkApplicationInfo application{};
    application.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    application.pApplicationName = "Centurion Launcher";
    application.apiVersion = VK_API_VERSION_1_0;
    VkInstanceCreateInfo info{};
    info.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    info.pApplicationInfo = &application;
    info.enabledExtensionCount = static_cast<uint32_t>(std::size(extensions));
    info.ppEnabledExtensionNames = extensions;
    VkInstance instance = VK_NULL_HANDLE;
    if (create(&info, nullptr, &instance) != VK_SUCCESS) {
        FreeLibrary(loader);
        return 2;
    }

    auto devices = reinterpret_cast<PFN_vkEnumeratePhysicalDevices>(get(instance, "vkEnumeratePhysicalDevices"));
    auto queues = reinterpret_cast<PFN_vkGetPhysicalDeviceQueueFamilyProperties>(get(instance, "vkGetPhysicalDeviceQueueFamilyProperties"));
    auto present = reinterpret_cast<PFN_vkGetPhysicalDeviceWin32PresentationSupportKHR>(get(instance, "vkGetPhysicalDeviceWin32PresentationSupportKHR"));
    auto deviceExtensions = reinterpret_cast<PFN_vkEnumerateDeviceExtensionProperties>(get(instance, "vkEnumerateDeviceExtensionProperties"));
    auto destroy = reinterpret_cast<PFN_vkDestroyInstance>(get(instance, "vkDestroyInstance"));

    bool available = false;
    uint32_t count = 0;
    if (devices && queues && present && deviceExtensions && devices(instance, &count, nullptr) == VK_SUCCESS && count) {
        std::vector<VkPhysicalDevice> physical(count);
        if (devices(instance, &count, physical.data()) == VK_SUCCESS) {
            for (auto device : physical) {
                uint32_t extensionCount = 0;
                if (deviceExtensions(device, nullptr, &extensionCount, nullptr) != VK_SUCCESS) {
                    continue;
                }
                std::vector<VkExtensionProperties> properties(extensionCount);
                if (deviceExtensions(device, nullptr, &extensionCount, properties.data()) != VK_SUCCESS) {
                    continue;
                }
                bool swapchain = false;
                for (const auto& property : properties) {
                    swapchain |= std::strcmp(property.extensionName, VK_KHR_SWAPCHAIN_EXTENSION_NAME) == 0;
                }
                if (!swapchain) {
                    continue;
                }
                uint32_t familyCount = 0;
                queues(device, &familyCount, nullptr);
                std::vector<VkQueueFamilyProperties> families(familyCount);
                queues(device, &familyCount, families.data());
                for (uint32_t family = 0; family < familyCount; ++family) {
                    if (families[family].queueCount && (families[family].queueFlags & VK_QUEUE_GRAPHICS_BIT) && present(device, family)) {
                        available = true;
                        break;
                    }
                }
                if (available) {
                    break;
                }
            }
        }
    }
    if (destroy) {
        destroy(instance, nullptr);
    }
    FreeLibrary(loader);
    return available ? 0 : 3;
}
